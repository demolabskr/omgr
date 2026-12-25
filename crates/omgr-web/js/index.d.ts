/**
 * 연결 함수가 던지는 오류. `loadPage`가 `QUERY_INVALID`와 함께 지금 볼 수 있는 열을 `columns`로 알리면
 * 권한을 잃은 열의 조건을 빼고 다시 조회한다.
 */
export interface ConnectionError extends Error {
  code?: ErrorCode;
  requestId?: number | string | null;
  columns?: string[];
  /** 몇 초 뒤에 다시 하면 되는지. `NETWORK_ERROR`와 `SERVER_BUSY`에 쓴다. */
  retryAfter?: number;
}

/** 표시 문구와 무관한 오류 코드. 연결 함수가 던진 다른 코드도 그대로 전달될 수 있다. */
export type ErrorCode =
  | "NETWORK_ERROR"
  | "SERVER_ERROR"
  | "ACCESS_DENIED"
  | "SESSION_EXPIRED"
  | "QUERY_INVALID"
  | "ROW_KEY_INVALID"
  | "RESPONSE_INVALID"
  | "EXPORT_NO_ROWS"
  | "EXPORT_NO_COLUMNS"
  | "EXPORT_DENIED"
  | "EXPORT_SCOPE_CHANGED"
  | "EXPORT_CONFIRMATION_EXPIRED"
  | "EXPORT_REQUEST_CONFLICT"
  | "EXPORT_GENERATION_FAILED"
  | "EXPORT_JOB_NOT_FOUND"
  | "EXPORT_FILE_EXPIRED"
  | "EXPORT_APPROVAL_REQUIRED"
  | "EXPORT_CANCELLED"
  | "PRINT_NO_ROWS"
  | "PRINT_NO_COLUMNS"
  | "PRINT_DENIED"
  | "PRINT_LIMIT"
  | "PRINT_SCOPE_CHANGED"
  | "PRINT_UNLOADED"
  | "PRINT_REASON_REQUIRED"
  | "PRINT_APPROVAL_REQUIRED"
  | "PRINT_TOO_SMALL"
  | "SERVER_BUSY"
  | "JOB_NOT_FOUND"
  | "JOB_CONFLICT"
  | "JOB_STOPPED"
  | "JOB_TIMEOUT"
  | "JOB_FILE_TOO_LARGE"
  | "JOB_DAILY_LIMIT"
  | "APPROVAL_REFUSED"
  | "EXPORT_WATERMARK"
  | "PRESET_INVALID"
  | "PRESET_OTHER_KIND"
  | "PRESET_NEWER"
  | "JOB_DOWNLOADS_USED"
  | "REQUIRED_INPUT"
  | "HANDLER_FAILED"
  | "FEATURE_NOT_CONNECTED"
  | "OPTION_INVALID"
  | "REVEAL_REASON_INVALID"
  | "FORMULA_INVALID"
  | "CHART_IMAGE_FAILED"
  | "LOCKED"
  | "LOCK_FAILED"
  | "SAVE_TIMEOUT"
  | "ENGINE_FAILED"
  | PluginErrorCode
  | (string & {});

export class OmgrError extends Error {
  constructor(code: ErrorCode, path?: string | null, options?: ErrorOptions);
  readonly code: ErrorCode;
  /** `OPTION_INVALID`일 때 문제의 위치. 예: `columns[1].key` */
  readonly path: string | null;
}

export type SortDirection = "asc" | "desc";

export interface Sort {
  key: string;
  direction: SortDirection;
}

export interface Permissions {
  read: boolean;
  detail: boolean;
  copy: boolean;
  export: boolean;
  search: boolean;
  sort: boolean;
  /** 필터와 상세 조건 */
  filter: boolean;
  /** 보기를 다른 사람과 함께 쓰는 것 */
  share: boolean;
  /** 가린 값의 원문을 보는 것 */
  reveal: boolean;
  /** 파일로 행을 더하거나 바꾸는 것 */
  import: boolean;
  /** 새 행을 더하는 것 */
  create: boolean;
  edit: boolean;
  delete: boolean;
  print: boolean;
  paste: boolean;
  /** `false`인 명령은 툴바, 메뉴와 단축키에서 없는 것으로 본다. */
  commands: Partial<Record<CommandName, boolean>>;
}

export type ColumnPermissions = Partial<Record<"copy" | "export" | "import" | "search" | "sort" | "filter" | "reveal" | "edit" | "print", boolean>>;

export type MaskKind = "name" | "phone" | "email" | "address" | "account" | "text";
export type MaskRule = MaskKind | { kind: MaskKind } | { kind: "custom"; keep: { start?: number; end?: number } };

/** 서버가 알리는 행별 거부 */
export interface RowAccess {
  deny?: string[];
  /** 열 키마다 막은 동작 */
  cells?: Record<string, string[]>;
}

export interface RevealRequest {
  cells: { key: string; column: string }[];
  reason?: string;
}
export interface RevealOptions {
  /** 청하지 않은 셀은 버린다. 남은 시간은 `seconds`와 옵션 가운데 짧은 쪽이다. */
  load: Registered<(request: RevealRequest & { proof?: string }, context: Context) => Promise<{ values: { key: string; column: string; value: string | number }[]; seconds?: number }>>;
  /** 추가 인증. 던지거나 `proof`가 없으면 열지 않는다. */
  verify?: Registered<(request: RevealRequest, context: Context) => Promise<{ proof: string }>> | null;
  /** 200자까지. 기본 `"none"` */
  reason?: "none" | "optional" | "required";
  /** 기본 `"cell"` */
  scope?: "cell" | "row";
  /** 5부터 600까지. 기본 `30` */
  seconds?: number;
}

/** 값, 검색어, 클립보드와 파일 내용은 들어 있지 않다. */
export interface AuditEntry {
  id: string;
  at: string;
  grid: string;
  action: "query" | "reveal" | "conceal" | "detail" | "copy" | "export" | "print" | "import" | "view.save" | "view.remove" | "view.apply" | "command" | "access" | "move" | "edit.save" | "edit.discard" | "edit.batch" | "job.cancel" | "job.retry" | "job.regenerate";
  result: "started" | "done" | "partial" | "denied" | "failed";
  source: "user" | "api";
  count?: number;
  code?: string;
  scope?: string;
  /** `auditTargets`를 켰을 때만. 100개까지 */
  targets?: { key: string; column?: string }[];
  reason?: string;
  /** `auditValues`를 켰을 때 저장을 마친 기록에만. 100개까지. 가린 열은 없다. */
  changes?: { key: string; column: string; before: unknown; after: unknown }[];
}

// ── 편집 ─────────────────────────────────────────────────────

export type EditorName =
  | "text" | "textarea" | "number" | "currency" | "percent" | "date" | "datetime" | "time"
  | "checkbox" | "select" | "multiselect" | "autocomplete" | "color";

export interface CustomEditor<Value = any, Row extends object = Record<string, any>> {
  kind: "custom";
  /** `element`에 입력 요소를 넣는다. `text`는 바로 입력으로 시작했을 때의 첫 글자이고 아니면 `null`이다. */
  open: Registered<(request: {
    value: Value; row: Row; column: string; text: string | null; element: HTMLElement; commit: () => void; cancel: () => void;
  }) => { value(): unknown; focus?(): void; close?(): void }>;
  /** 편집기의 값을 저장할 값으로 바꾼다. `undefined`면 바뀌지 않은 것으로 본다. */
  parse?: Registered<(value: any) => Value | undefined>;
}
export type Editor<Value = any, Row extends object = Record<string, any>> =
  | EditorName
  | { kind: Exclude<EditorName, "number" | "currency" | "percent" | "autocomplete"> }
  | {
    kind: "number" | "currency" | "percent";
    /** 위아래 화살표로 늘리고 줄이는 크기 */
    step?: number;
    /** 백분율의 저장 방식. `"ratio"`(기본)는 12.5%를 0.125로 둔다. */
    stored?: "ratio" | "number";
  }
  | { kind: "autocomplete"; /** 후보에 없는 값도 받는다. */ free?: boolean }
  | CustomEditor<Value, Row>;

export interface Rules<Value = any, Row extends object = Record<string, any>> {
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  /** 숫자나 `2027-01-01` 형식의 날짜 */
  min?: number | string;
  max?: number | string;
  /** 값 전체가 맞아야 한다. */
  pattern?: RegExp | string;
  /** 서버 처리 표에서는 받은 행만 본다. */
  unique?: boolean;
  /** 까닭을 돌려주면 막는다. */
  validate?: Registered<(value: Value, row: Row) => string | null | undefined>;
  messages?: Partial<Record<"required" | "minLength" | "maxLength" | "min" | "max" | "pattern" | "unique" | "validate", string>>;
}

export interface Change {
  key: string;
  kind: "new" | "changed" | "deleted";
  /** `editing.version`을 정했을 때만 */
  version?: unknown;
  values: Record<string, unknown>;
  before: Record<string, unknown>;
  /** 새 행을 다른 행의 위나 아래에 추가했을 때만 */
  near?: { key: string; side: "above" | "below" };
}
export interface SaveResult {
  key: string;
  status: "saved" | "failed" | "conflict" | "waiting";
  /** 저장한 뒤의 행. 있으면 이 값을 쓴다. */
  row?: Record<string, unknown>;
  /** 새 행에 서버가 정한 키 */
  newKey?: string;
  errors?: { column?: string; code?: string; message: string }[];
  /** 충돌한 지금의 행. `null`이면 지워졌다. */
  current?: Record<string, unknown> | null;
  code?: string;
}
/** 채울 줄 하나. `values`와 `rows`는 채우는 방향의 순서다. */
export interface FillContext<Row extends object = Record<string, any>> {
  column: string;
  values: unknown[];
  rows: Row[];
  /** 돌려줄 값의 수 */
  count: number;
  direction: "down" | "up" | "right" | "left";
}

export type BatchAction = "paste" | "cut" | "clear" | "fill" | "replace" | "addRows" | "duplicate" | "undo" | "redo";
export interface BatchDetail {
  action: BatchAction;
  /** 바꾸는 셀의 수 */
  count: number;
  /** 추가하거나 없애는 행의 수 */
  rows: number;
  cells: { key: string; column: string; before: unknown; value: unknown }[];
  /** 추가하거나 없앤 행. 추가하기 전에는 키가 없어 비어 있다. */
  keys: string[];
}
export type HistoryName = Exclude<BatchAction, "undo" | "redo"> | "edit" | "delete" | "revert" | "move";

// ── 찾기 ─────────────────────────────────────────────────────

export interface Find {
  text: string;
  caseSensitive: boolean;
  /** 셀 전체가 같아야 한다. */
  whole: boolean;
  regex: boolean;
}
export interface FindOptions {
  /** 바꾸기. `editing`이 있어야 한다. 기본 `true` */
  replace?: boolean;
  /** 자바스크립트 정규식. 기본 `true` */
  regex?: boolean;
  scopes?: ("selection" | "page" | "all")[];
  /** 한 번에 바꾸는 수이자 서버에서 받는 수. 기본 `1000` */
  max?: number;
}
export interface FindRequest {
  query: Pick<Query, "search" | "filters" | "condition" | "sort">;
  find: Find;
  /** 화면에 보이는 열 */
  columns: string[];
  limit: number;
}
export interface FindResult<Row extends object = Record<string, any>> {
  total: number;
  /** `index`는 검색 결과에서의 순번(0부터)이다. */
  matches: { key: string; column: string; index: number; row: Row }[];
  /** 목록 응답과 같다. */
  masked?: PageResult<Row>["masked"];
  access?: PageResult<Row>["access"];
}

export interface EditingOptions<Row extends object = Record<string, any>> {
  /** 저장하는 때. 기본 `"cell"` */
  when?: "cell" | "row" | "manual" | "auto";
  /** `"auto"`에서 마지막 확정 뒤에 기다리는 시간(ms). 기본 `1500` */
  delay?: number;
  /** 붙여넣기. 기본 `true`. `max`는 한 번에 바꾸는 셀의 수이고 지우기와 채우기에도 쓴다. 기본 `10000` */
  paste?: boolean | { max?: number };
  /** 자동 채우기. 기본 `true` */
  fill?: boolean | { rule?: Registered<(context: FillContext<Row>) => unknown[] | null | undefined> | null };
  /** 실행 취소. 기본 `true`. `saved: false`면 이미 저장한 값은 되돌리지 않는다. */
  undo?: boolean | { limit?: number; saved?: boolean };
  /** 편집을 시작하는 동작. 기본 `["doubleClick", "F2", "type"]` */
  start?: ("doubleClick" | "F2" | "type" | "enter" | "click")[];
  /** 값을 화면 가득 여는 편집 창. 기본 `"auto"`는 손가락으로 쓰는 작은 화면에서만 연다. */
  sheet?: "auto" | boolean;
  /** 행의 판을 담은 필드 */
  version?: string | null;
  /** 서버 처리 표에는 꼭 있어야 한다. 같은 `requestId`는 두 번 반영하지 않는다. */
  save?: Registered<(request: { requestId: string; changes: Change[]; /** `lock`을 쓸 때 지금 가진 잠금의 식별자 */ locks?: string[] }, context: Context) => Promise<{ results: SaveResult[] }>>;
  /** 저장의 답을 기다리는 시간(ms). 지나면 끊고 저장됐는지 모르는 것으로 둔다. 기본 `30000`, `0`이면 끝없이 기다린다. */
  timeout?: number;
  /** 서버의 확인. 까닭을 돌려주면 막는다. */
  check?: Registered<(request: { key: string; column: string; value: unknown; row: Row }, context: Context) => Promise<string | null>>;
  /** 여러 셀에 걸친 조건. 열마다의 까닭을 돌려준다. */
  validate?: Registered<(row: Row, place: { key: string }) => Record<string, string> | null | undefined>;
  rows?: { add?: boolean; remove?: boolean; defaults?: Registered<() => Partial<Row>> };
  /** 연결이 끊긴 동안. `"queue"`(기본)는 변경을 보관하고 `"readonly"`는 새 편집을 막는다. */
  offline?: "queue" | "readonly";
  /** 고치는 동안 받는 잠금. 적지 않으면 저장할 때의 충돌만 본다. `save`가 있어야 한다. */
  lock?: LockOptions<Row> | null;
}

/** `cell`은 행과 열, `row`는 행, `grid`는 모두 `null`, 앱이 정한 범위는 `name`만 담는다. */
export interface LockTarget {
  key: string | null;
  column: string | null;
  name: string | null;
}
export interface Lock {
  id: string;
  key?: string | null;
  column?: string | null;
  name?: string | null;
  /** 덮는 행과 열. 적지 않으면 모두다. */
  keys?: string[] | null;
  columns?: string[] | null;
  /** 앞으로 남은 시간(ms) */
  ttl?: number;
  by?: { id?: string; name?: string } | null;
}
export interface LockOptions<Row extends object = Record<string, any>> {
  /** 기본 `"row"`. 함수는 앱이 정한 범위의 이름을 돌려준다. */
  scope?: "cell" | "row" | "grid" | Registered<(target: { key: string; column: string | null; row: Row }) => string>;
  acquire: Registered<(request: { requestId: string; targets: LockTarget[] }, context: Context) => Promise<{ locks: Lock[]; refused?: { target: LockTarget; by?: Lock["by"] }[] }>>;
  /** 지금도 가진 것만 돌려준다. */
  renew: Registered<(request: { ids: string[] }, context: Context) => Promise<{ locks: Lock[] }>>;
  release: Registered<(request: { ids: string[] }) => unknown>;
  /** 이 시간(ms) 동안 쓰지 않으면 놓는다. `0`이면 놓지 않는다. 기본 `300000` */
  idle?: number;
}

/** 저장하지 않은 변경 하나 */
export interface PendingChange {
  key: string;
  kind: "new" | "changed" | "deleted";
  state: "idle" | "checking" | "invalid" | "saving" | "failed" | "conflict" | "waiting";
  values: Record<string, unknown>;
  before: Record<string, unknown>;
  errors: { column?: string; message: string }[];
  code?: string;
}

// ── 수식 ──────────────────────────────────────────────────────

/** 정확히 중간인 값과 방향을 다루는 방식 */
export type Rounding = "halfUp" | "halfEven" | "up" | "down" | "ceiling" | "floor";
export type FormulaErrorCode =
  | "#DIV/0!" | "#VALUE!" | "#REF!" | "#NAME?" | "#NUM!" | "#N/A" | "#CIRC!" | "#PERMISSION!" | "#TIMEOUT!" | "#LIMIT!"
  | (string & {});

/** 식이 가리키는 곳. `row`가 없으면 식이 있는 행이고 `rows`가 없으면 모든 행이다. */
export type FormulaRef =
  | { row?: string; column: string }
  | { rows?: string[]; columns: string[] }
  /** 지워져서 찾을 수 없는 곳 */
  | { lost: FormulaErrorCode };

/** 행의 `formulas.field` 칸에 열마다 저장하는 식 */
export interface StoredFormula {
  text: string;
  /** 있으면 정렬하거나 행을 끼운 뒤에도 같은 셀을 찾는다. */
  refs?: FormulaRef[];
  error?: FormulaErrorCode;
  calculatedAt?: string;
  version?: number;
  engine?: string;
}

/** 셀 하나의 식을 볼 수 있는지, 고칠 수 있는지 정하는 함수 */
export type FormulaRule<Row extends object = Record<string, any>> = boolean | Registered<(cell: { key: string; column: string; row: Row }) => boolean>;

export interface NumericOptions {
  /** 십진수로 계산한다. 기본 `false` */
  decimal?: boolean;
  /** 결과를 맞출 소수 자릿수. 없으면 맞추지 않는다. */
  digits?: number | null;
  /** 기본 `"halfUp"` */
  rounding?: Rounding;
}

export interface FormulaOptions<Row extends object = Record<string, any>> {
  /** 셀의 식을 담는 행의 칸. 기본 `"formulas"` */
  field?: string;
  /** 저장할 것. 기본 `"both"`. `"result"`면 저장한 뒤에 식이 남지 않는다. */
  store?: "both" | "source" | "result";
  /** 식과 함께 저장할 정보. 기본 `["refs", "error"]` */
  extras?: ("refs" | "error" | "calculatedAt" | "version" | "engine")[];
  /** 기본 `"auto"`. `"manual"`이면 `F9`나 `recalculate()`에서 계산한다. */
  mode?: "auto" | "manual";
  /** 함수에서 방식을 정하지 않았을 때의 반올림. 기본 `"halfUp"` */
  rounding?: Rounding;
  /** 쓸 수 있는 함수. 없으면 모두 쓴다. */
  functions?: string[] | null;
  /** `@이름`으로 가리키는 범위. `rows`가 없으면 모든 행이다. */
  names?: Record<string, { columns: string[]; rows?: string[] }>;
  /**
   * 식에서 읽을 다른 표. `단가표![단가]`처럼 그 표의 열 전체를 가리킨다. 나중에 만들 표는 함수로 잇는다.
   * 그 표에서 확정된 값만 읽고, 그 표의 사용자가 볼 수 없는 열은 `#PERMISSION!`이다.
   */
  grids?: Record<string, OmgrGridElement | (() => OmgrGridElement | null | undefined)>;
  limits?: {
    length?: number; depth?: number; arguments?: number; cells?: number; operations?: number;
    /** 식 하나의 시간(ms) */
    formulaTime?: number;
    /** 전체 계산의 시간(ms) */
    totalTime?: number;
  };
  /** 앱이 정한 오류 */
  errors?: Record<string, { title: Label; help?: Label }>;
  /** 빈 셀을 산술식에 쓰면 오류로 본다. 기본 `false` */
  strict?: boolean;
  /** 숫자로 읽을 수 있는 글자를 숫자로 바꾼다. 기본 `false` */
  coerce?: boolean;
  /** 범위의 바로 뒤에 넣은 행까지 범위를 넓힌다. 기본 `false` */
  extend?: boolean;
  /** 표 위의 수식 입력줄. 기본 `true` */
  bar?: boolean;
  /** 열 글자와 행 번호. 기본 `true` */
  addresses?: boolean;
  /** 식을 볼 수 있는지. 볼 수 없으면 결과만 보인다. 서버 처리에서는 서버가 식을 빼고 보내야 한다. */
  view?: FormulaRule<Row>;
  edit?: FormulaRule<Row>;
}

export interface CalculateDetail {
  source: "user" | "api" | "remote" | (string & {});
  /** 결과가 바뀐 셀. 오류면 `value`가 `null`이다. */
  cells: { key: string; column: string; value: unknown; error: FormulaErrorCode | null }[];
  /** 행을 끼워 넓어진 식 */
  formulas: { key: string; column: string; text: string; refs: FormulaRef[] }[];
  /** 계산에 걸린 시간(ms) */
  elapsed: number;
  /** 시간 한도를 넘겨 멈췄다. */
  stopped: boolean;
}

// ── 집계와 자료 갱신 ──────────────────────────────────────────

export type TotalName = "sum" | "avg" | "min" | "max" | "count";
export type Totals = Record<string, { count: number; sum: number; avg: number | null; min: number | null; max: number | null }>;
export interface AggregateOptions {
  /** 숫자 열마다 보일 값 */
  columns: Record<string, TotalName[]>;
  /** 기본 `["result"]`. `"page"`는 쪽을 넘기는 표에서만 쓴다. */
  scopes?: ("all" | "result" | "loaded" | "page" | "selected")[];
  /** 기본 `"bottom"` */
  position?: "top" | "bottom";
  /** 통화를 담은 필드. 섞였으면 합계를 내지 않는다. */
  currencyKey?: string | null;
}

export interface RowChange {
  type: "update" | "add" | "remove";
  key: string;
  values?: Record<string, unknown>;
  /** 화면의 것보다 오래됐으면 버린다. */
  version?: unknown;
  at?: string | null;
  by?: string | null;
}
export type CardMode = "auto" | "card" | "table";
export interface CardOptions {
  /** 처음의 방식. `"auto"`는 `below`를 따른다. 사용자가 바꾼 것은 `storage`가 있으면 기기에 기억한다. */
  mode?: CardMode;
  /** 표가 이보다 좁으면(px) 카드로 보인다. 기본 `600` */
  below?: number;
  /** 카드의 제목으로 쓸 열. 기본은 보이는 첫 열 */
  title?: string | null;
  /** 제목 옆에 둘 열. 상태처럼 짧은 값에 쓴다. */
  badge?: string | null;
  /** 펼치지 않아도 보이는 항목의 수. 기본 `5` */
  fields?: number;
}
export interface LiveOptions {
  /** `"batch"`는 `interval`마다, `"manual"`은 사용자가 누를 때 반영한다. 기본 `"now"` */
  apply?: "now" | "batch" | "manual";
  /** 기본 `1000`(ms) */
  interval?: number;
  highlight?: {
    cells?: boolean; added?: boolean; removed?: boolean;
    /** 셀의 도움말에 앞의 값, 시각과 바꾼 사람을 보인다. 기본 `false` */
    before?: boolean; at?: boolean; by?: boolean;
  };
  /** 강조하는 시간(ms). 기본 `2000` */
  duration?: number;
  /** 새 행이 생기면 그 자리로 간다. 기본 `false` */
  follow?: boolean;
  /** 강조를 직접 그린다. */
  animate?: Registered<(change: { element: HTMLElement; type: "update" | "add" | "remove"; key: string }) => void>;
  /** 그리는 간격의 하한(ms). 기본 `100` */
  pace?: number;
  /** 보이지 않는 탭에서 모아 두는 시간(ms). `0`이면 돌아올 때까지 그리지 않는다. 기본 `5000` */
  background?: number;
  /** 그리지 않은 변경의 한도. 넘으면 버리고 다시 조회한다. 기본 `10000` */
  limit?: number;
}

/** 받은 변경과 그린 횟수. 시간은 받은 때부터 그릴 때까지이고 ms다. */
export interface LiveStats {
  received: number;
  applied: number;
  /** 오래됐거나 볼 수 없거나 한도를 넘어 쓰지 않은 변경 */
  skipped: number;
  waiting: number;
  draws: number;
  /** 빠진 변경이 있어 다시 조회한 횟수 */
  resyncs: number;
  delay: { last: number; average: number; longest: number };
}

export type PresencePlace = { key: string; column: string };
export type PresenceRange = { rows: string[]; columns: string[] };
export interface Person {
  id: string;
  name?: string;
  /** 사진의 주소. 그리지 못하면 이름의 첫 글자를 보인다. */
  image?: string;
  /** `#rrggbb`. 적지 않으면 `id`로 정한다. */
  color?: string;
  cell?: PresencePlace | null;
  editing?: boolean;
  range?: PresenceRange | null;
}
export interface PresenceOptions {
  /** 내 식별자. 목록에서 뺀다. */
  me?: string | null;
  /** 보일 것. 기본은 모두다. */
  show?: ("count" | "list" | "cell" | "editing" | "range" | "name" | "image")[];
  /** 내 상태에서 보낼 것. 기본은 아무것도 보내지 않는다. */
  share?: ("cell" | "editing" | "range")[];
  /** 200ms마다 한 번까지 부른다. 보내지 못했으면 `false`를 돌려준다. */
  send?: Registered<(state: { cell?: PresencePlace | null; editing?: boolean; range?: PresenceRange | null }) => unknown>;
}

export type StatusItem = "total" | "found" | "selected" | "cells" | "stats" | "place" | "changes" | "loadedAt" | "loading" | "connection";

export type Paper = "A3" | "A4" | "A5" | "B4" | "B5" | "Letter" | "Legal";
/** 길이는 모두 mm */
export interface PrintSetup {
  /** 기본 `"A4"`. `B4`와 `B5`는 JIS 크기다. */
  paper?: Paper | { width: number; height: number };
  /** 기본 `"portrait"` */
  orientation?: "portrait" | "landscape";
  /** 기본 `"normal"`(12mm) */
  margins?: "normal" | "narrow" | "wide" | number | { top?: number; right?: number; bottom?: number; left?: number };
  /** 용지 너비에 맞춤(기본), 한 쪽에 맞춤이나 10~400% */
  scale?: "width" | "page" | number;
  /** 화면의 테마와 이어지지 않는다. */
  theme?: {
    /** 기본은 흑백 */
    color?: boolean;
    /** 제목 줄의 바탕색. 기본 `true` */
    background?: boolean;
    /** 조건부 서식을 넣을지. 흑백이면 굵기와 기호만 남는다. 기본 `false` */
    formats?: boolean;
    borders?: "all" | "rows" | "none";
    font?: string | null;
    /** 글자의 크기(px). 없으면 화면과 같다. */
    size?: number | null;
  };
  /** `aggregates`에 정한 집계를 쪽마다(`page`, 기본 `false`), 마지막에(`all`, 기본 `true`) 적는다. */
  totals?: { page?: boolean; all?: boolean };
  /** 맨 위 묶음마다 새 쪽에서 시작한다. */
  groupPages?: boolean;
  /** 화면에서 접은 묶음은 접은 채로 인쇄한다. */
  folded?: boolean;
  /** 열려 있는 차트를 표와 함께 인쇄할지. 기본 `"both"` */
  content?: "both" | "table" | "chart";
}
/** 창에서 고르거나 `print`에 준 머리글과 바닥글. 적지 않은 자리는 옵션을 따른다. */
export type PrintTexts = string | false | null | { left?: string | null; center?: string | null; right?: string | null };
export interface PrintChoice extends PrintSetup {
  header?: PrintTexts;
  footer?: PrintTexts;
}
export interface PrintRequest {
  scope: ExportScope;
  query: Query;
  /** `null`이면 조건에 맞는 행에서 `excludedKeys`를 뺀 것 */
  keys: string[] | null;
  excludedKeys: string[] | null;
  resultId: string | null;
  columns: string[];
  reason?: string;
  /** `approveExport`가 준 승인. 서버가 다시 확인한다. */
  approval?: string;
}
export interface PrintDocument {
  /** 혼자서도 열리는 HTML 문서 */
  html: string;
  title: string;
  count: number;
  pages: number;
  columns: string[];
  setup: PrintChoice;
}
/** 글자에 넣을 값. 글자에서는 `{user}`처럼 적는다. 머리글과 바닥글에는 쪽 번호와 조건도 있다. */
export interface PrintFacts {
  label: string;
  user: string;
  userId: string;
  company: string;
  date: string;
  time: string;
  title: string;
  subtitle: string;
  /** 지금의 검색어와 조건 */
  filters: string;
  count: string;
}
/** 글자에 `{user}`처럼 이름을 넣거나 함수로 만든다. `"{logo}"`는 `logo`의 그림이다. */
export type PrintSpot = string | Registered<(facts: PrintFacts & { page: number; pages: number }) => string>;
/** 글자나 함수만 주면 가운데에 놓는다. */
export type PrintBand = PrintSpot | { left?: PrintSpot | null; center?: PrintSpot | null; right?: PrintSpot | null };
export interface Watermark {
  /** 문구. `{user}`, `{userId}`, `{company}`, `{label}`, `{date}`, `{time}`을 넣을 수 있다. */
  text?: string | Registered<(facts: Partial<PrintFacts>) => string>;
  image?: string | null;
  /** 기본 `0.12` */
  opacity?: number;
  /** 글자의 크기(px). 기본 `16` */
  size?: number;
  /** 넣지 못하면 내보내지 않는다. 기본 `false` */
  required?: boolean;
  /** 서버에 맡긴 인쇄물이나 파일에는 서버가 넣는다. 필수인데 이것이 없으면 서버에 맡기지 않는다. */
  server?: boolean;
}
/** 화면, 인쇄물과 파일마다의 워터마크. 화면 캡처를 막는 기능은 아니다. */
export interface WatermarkOptions {
  user?: string;
  userId?: string;
  company?: string;
  screen?: string | Watermark | Registered<(facts: Partial<PrintFacts>) => string> | null;
  print?: string | Watermark | Registered<(facts: Partial<PrintFacts>) => string> | null;
  xlsx?: string | Watermark | Registered<(facts: Partial<PrintFacts>) => string> | null;
}
export interface PrintOptions<Row extends object = Record<string, any>> extends PrintSetup {
  /** 쪽마다 위에 되풀이한다. */
  header?: PrintBand | false | null;
  /** 쪽마다 아래에 되풀이한다. 기본은 가운데의 쪽 번호이고 한 쪽뿐이면 적지 않는다. */
  footer?: PrintBand | false | null;
  subtitle?: string;
  /** 머리글과 바닥글의 `{logo}`. `height`는 mm이고 기본 `8` */
  logo?: string | { image: string; height?: number } | null;
  /** 인쇄할 열의 순서와 너비(px). 화면에서 숨긴 열도 넣을 수 있다. 없으면 화면에 보이는 열이다. */
  columns?: (string | { key: string; width?: number | null })[] | null;
  /** 인쇄 창에서 미리보기를 쓸지. 기본 `true` */
  preview?: boolean;
  scopes?: ExportScope[];
  /** 브라우저에서 한 번에 인쇄할 행의 수. 기본 2,000 */
  maxRows?: number;
  /** 첫 쪽 위의 제목. 없으면 표의 제목이고 `false`면 적지 않는다. */
  title?: string | false | null;
  /** 참이면 그 행부터 새 쪽에 놓는다. */
  breakBefore?: Registered<(row: Row, previous: Row) => boolean> | null;
  /** 대상과 권한을 서버가 확인한다. 준비할 때와 인쇄 창을 열기 직전에 부른다. */
  check?: Registered<(request: PrintRequest, context: Context) => Promise<{ count: number; columns?: string[]; /** 막아서 뺀 행의 수 */ excluded?: number; /** 대상의 식별자. 다시 물었을 때 달라졌으면 인쇄하지 않는다. */ resultId?: string }>> | null;
  /** 서버 처리 표에서 인쇄할 행. 없으면 `loadPage`로 쪽마다 받는다. */
  loadRows?: Registered<(request: PrintRequest, context: Context) => Promise<Row[] | { rows: Row[]; masked?: string[] | Record<string, string[]>; access?: Record<string, RowAccess> }>> | null;
  /** 많은 행을 서버에 맡긴다. `jobs`가 있어야 한다. 행은 보내지 않는다. */
  send?: Registered<(request: PrintRequest & { setup: PrintChoice; title: string; approval?: string }, context: Context) => Promise<{ jobId: string } & Record<string, unknown>>> | null;
  /** 브라우저의 인쇄 창 대신 부른다. */
  print?: Registered<(document: PrintDocument, context: Context) => void | Promise<void>> | null;
}

/** 뒤의 것은 플러그인이 더한 형식의 `플러그인/이름`이다. */
export type FileFormat = "xlsx" | "csv" | "json" | `${string}/${string}`;
export type ExportScope = "all" | "page" | "selected" | "cells" | "everything";
export type ImportMode = "append" | "upsert" | "update" | "replace" | "compare";
export type FileValue = string | number | boolean | null;

export interface FileRule {
  /** 넘으면 실행하지 않는다. */
  max?: number;
  /** 기본 `"none"` */
  reason?: "none" | "optional" | "required";
  /** `approveExport`로 승인받는다. */
  approval?: boolean;
}
export interface EgressOptions {
  /** `max`는 셀의 수다. */
  copy?: boolean | { max?: number };
  drag?: boolean | { max?: number };
  /** 파일의 `max`는 행의 수다. */
  xlsx?: boolean | FileRule;
  csv?: boolean | FileRule;
  json?: boolean | FileRule;
  /** `max`는 행의 수다. */
  print?: boolean | FileRule;
  /** 플러그인이 더한 형식. 적지 않으면 xlsx, csv, json의 제한을 모두 따른다. */
  [added: `${string}/${string}`]: boolean | FileRule | undefined;
}

/** 파일의 값을 열의 값으로 바꾸는 규칙. `type`은 열의 자료형에서 정한다. */
export interface ColumnImport<Value = any, Row extends object = Record<string, any>> {
  /** 파일에서 쓰는 다른 이름 */
  aliases?: string[];
  type?: "text" | "number" | "boolean" | "date" | "datetime" | "time";
  /** 언제나 글자로 둔다. 앞자리 0이 있는 번호에 쓴다. */
  identifier?: boolean;
  required?: boolean;
  /** 기본 `true` */
  nullable?: boolean;
  /** 기존 행을 고칠 때의 빈 셀. 기본 `"keep"` */
  empty?: "keep" | "null" | "blank" | "default" | "error";
  default?: string | number | boolean;
  nullText?: string[];
  number?: { decimal?: "." | ","; group?: "," | "." | " " | "'" | ""; currency?: string[]; percent?: "ratio" | "number"; digits?: number; round?: "half" | "up" | "down"; exact?: boolean };
  date?: { formats?: string[]; order?: "ymd" | "mdy" | "dmy"; unix?: "seconds" | "milliseconds"; zone?: number; to?: number };
  /** 글자를 돌려주면 그 까닭으로 막는다. 던지면 검사하지 못한 것으로 보고 막는다. */
  validate?: Registered<(value: Value, row: Partial<Row>) => string | null | undefined | true>;
}

export interface FileReadOptions {
  sheet?: string;
  /** 1부터 센 머리글의 행. `null`이면 머리글이 없다. 없으면 짐작한다. */
  header?: { row: number; rows?: number } | null;
  emptyRows?: "keep" | "drop";
  trim?: boolean;
  csv?: { encoding?: string; delimiter?: string; quote?: boolean };
  /** `children`은 하위 행이 든 배열의 이름이다. 계층형 표에서는 `"children"`을 읽는다. */
  json?: { path?: string; keys?: string[]; children?: string };
  xlsx?: { values?: "raw" | "display"; merged?: "first" | "repeat"; hiddenRows?: boolean; hiddenColumns?: boolean; hiddenSheets?: boolean };
  unguard?: boolean;
}

export interface ImportRow {
  index: number;
  state: "new" | "changed" | "same" | "error";
  key: string | null;
  /** 연결한 열의 값. 파일에 없는 값은 빠진다. */
  row: Record<string, FileValue>;
}
export interface ImportFailure {
  index: number;
  /** 없으면 행 전체의 오류다. */
  key?: string;
  code: string;
  message?: string;
}
export interface ImportCheckRequest {
  mode: ImportMode;
  rows: ImportRow[];
  columns: string[];
  /** 사용자가 뺀 행의 키. 전체 교체에서도 지우지 않는다. */
  keep: string[];
  scope: Query;
}
export interface ImportCheckResult {
  rows: {
    index: number;
    state: ImportRow["state"];
    changes?: { key: string; before: FileValue; after: FileValue }[];
    errors?: { key?: string; code: string; message?: string }[];
  }[];
  /** 파일에 없는 기존 행의 키 */
  missing?: string[];
  missingCount?: number;
  /** 반영할 때 그대로 돌려받는다. 그사이 원본이 바뀌었는지 확인하는 데 쓴다. */
  token?: string;
}
export interface ImportApplyRequest extends Omit<ImportCheckRequest, "scope"> {
  /** 같은 키면 두 번 반영하지 않아야 한다. */
  requestKey: string;
  /** 지울 행의 키. 전체 교체에만 있다. 나눠 보내면 마지막 구간에만 담는다. */
  remove: string[];
  token?: string;
  /** 나눠 보내거나, 여러 파일을 모두 맞아야 반영할 때 있다. */
  part?: ImportPart;
  /** `images`를 켰을 때 읽은 시트의 그림. 나눠 보내면 그 행이 든 구간에 담는다. */
  images?: ImportImage[];
}

/** 엑셀 파일에 붙어 있던 그림. 행과 열은 1부터 센 왼쪽 위 셀이다. */
export interface ImportImage {
  file: string; sheet: string; row: number; column: number;
  /** 파일에 적힌 이름이나 설명 */
  name: string; type: string;
  /** 그 자리의 열. 연결하지 않은 열이면 null이다. */
  key: string | null;
  /** 그 행의 키 */
  rowKey: string | null;
  /** `rows`에 있는 행의 `index`. 이번에 반영하지 않는 행이면 null이다. */
  index: number | null;
  blob: Blob;
}

/** 같은 `requestKey`로 0번부터 차례로 보낸다. */
export interface ImportPart {
  index: number;
  count: number;
  /** 모든 구간의 행 수 */
  total: number;
  /** 참이면 마지막 구간까지 받은 뒤 한 번에 반영하고, 하나라도 틀리면 아무것도 반영하지 않는다. */
  atomic: boolean;
}

/** `all`은 모두 맞아야 반영하고, `files`는 오류가 있는 파일을 통째로, `rows`는 오류가 있는 행만 뺀다. */
export type ImportAcross = "all" | "files" | "rows";

export interface ImportOptions {
  /** 처음 것이 기본이다. */
  modes?: ImportMode[];
  /** `"skip"`이 없으면 오류가 있는 동안 반영할 수 없고, `"fix"`가 없으면 화면에서 고칠 수 없다. */
  errors?: ("stop" | "skip" | "fix")[];
  formats?: FileFormat[];
  /** 기존 행을 찾는 열. 기본은 `rowKey`다. */
  key?: string;
  /** 기본 `10` */
  maxFiles?: number;
  limits?: { bytes?: number; unpacked?: number; ratio?: number; sheets?: number; rows?: number; columns?: number; cells?: number; text?: number };
  read?: FileReadOptions;
  /** 기본 `"column"` */
  detect?: "column" | "auto" | "text";
  /** 시간대를 적은 일시를 바꿀 시간대. UTC에서의 분이다. */
  zone?: number | null;
  check?: Registered<(request: ImportCheckRequest, context: Context) => Promise<ImportCheckResult>>;
  /** 브라우저 처리 표에 주면 표를 바꾸기 전에 부른다. 그사이 원본이 바뀌었으면 `IMPORT_CHANGED`를 던진다. */
  apply?: Registered<(request: ImportApplyRequest, context: Context) => Promise<{ applied: number; failed?: ImportFailure[] }>>;
  source?: Registered<(context: Context) => Promise<File | Blob | object[]>>;
  /** 기본 `"remember"`. `storage`가 있어야 기억한다. */
  mapping?: "remember" | "ask";
  /** 묻지 않을 단계 */
  skip?: ("sheet" | "columns")[];
  /** 한 번에 보내는 행 수. 넘으면 나눠 보낸다. 기본 `5000` */
  chunk?: number;
  /** 엑셀 파일의 그림을 `apply`에 함께 넘긴다. PNG, JPEG, GIF, BMP만 읽는다. 기본 `false`이고 이때는 그림이 있다는 것만 알린다. */
  images?: boolean;
  /** 파일이 여럿일 때 고를 수 있는 반영 단위. 처음 것이 기본이다. */
  across?: ImportAcross | ImportAcross[];
}

export interface ExportSheet {
  name: string;
  columns: { key: string; title: string; type?: ColumnImport["type"]; identifier?: boolean; width?: number; align?: "start" | "center" | "end"; format?: string }[];
  rows: (FileValue[] | Record<string, FileValue>)[];
}
export interface ExportOptions {
  /** 처음 것이 기본이다. */
  formats?: FileFormat[];
  scopes?: ExportScope[];
  /** `{gridName}`, `{title}`, `{date}`, `{time}`, `{datetime}`, `{year}`, `{month}`, `{day}`, `{userName}`과 `nameValues`의 변수. 기본 `"{title}_{date}"` */
  fileName?: string;
  nameValues?: Registered<() => Record<string, string | number> | Promise<Record<string, string | number>>>;
  /** 기본 `"raw"` */
  values?: "raw" | "display";
  /** 엑셀 파일에 남길 것. `headers`(여러 단의 제목)와 `freeze`(제목 줄 고정)는 기본으로 켜져 있다. `links`는 링크 셀을 누를 수 있게, `protect`는 셀을 고치지 못하게 한다. 시트 보호는 누구나 풀 수 있다. */
  keep?: ExportKeep;
  /** 셀에 넣을 그림의 주소. 엑셀 파일에만 넣는다. 다른 곳의 그림은 그쪽에서 허용(CORS)해야 읽을 수 있다. 브라우저 처리 표에만 쓴다. */
  images?: Record<string, Registered<(at: { key: string; row: any; value: unknown }) => string | null | undefined>>;
  /** 마지막에 합계 행을 넣는다. 나눈 파일마다 그 파일의 합계를 넣는다. `aggregates`나 `rollup`이 있는 숫자 열을 더한다. 기본 `false` */
  totals?: boolean;
  /** 묶은 표를 화면처럼 제목과 소계를 넣어 담는다. 브라우저 처리 표에만 쓴다. 기본 `false` */
  grouped?: boolean;
  csv?: { encoding?: string; delimiter?: string; newline?: "crlf" | "lf"; quote?: "needed" | "all" | "none"; guard?: boolean };
  json?: { shape?: "objects" | "arrays" | "nested" | "tree" | "lines" | "columns"; indent?: number; path?: string; names?: "key" | "title" };
  /** 브라우저 처리 표에서 XLSX에 더할 시트. 다른 표도 넣을 수 있다. */
  sheets?: Registered<() => (OmgrGridElement | ExportSheet)[] | Promise<(OmgrGridElement | ExportSheet)[]>>;
  /** 행 수에 따라 파일을 만드는 곳. 열이 많으면 더 일찍 넘긴다. 기본 `{ direct: 1000, worker: 10000, server: 100000 }` */
  run?: { direct?: number; worker?: number; server?: number };
  /** 나누는 기준. 둘 이상이면 ZIP 하나로 준다. `false`면 나누지 않는다. 기본 `{ rows: 100000, into: "files" }` */
  split?: false | ExportSplit;
  /** 서버가 쓸 자료의 시점. 기본 `"request"` */
  basis?: ExportBasis;
}

export interface ExportKeep {
  widths?: boolean; fonts?: boolean; colors?: boolean; borders?: boolean; formats?: boolean;
  headers?: boolean; freeze?: boolean; filter?: boolean; links?: boolean; images?: boolean; protect?: boolean;
}

/** 값이나 날짜 단위로 나누는 기준. 열 이름만 적으면 날짜는 월마다 나눈다. `of`는 브라우저 처리 표에만 쓴다. */
export type ExportSection = string | { key: string; unit?: DateUnit; steps?: GroupSteps } | { label: Label; of: Registered<(at: { key: string; row: any }) => string> };

export interface ExportSplit {
  /** 처음에 고를 기준 */
  by?: ExportSection;
  /** 창에서 고를 수 있는 기준 */
  choices?: ExportSection[];
  rows?: number;
  /** `"sheets"`는 XLSX에만 쓴다. */
  into?: "files" | "sheets";
  maxBytes?: number;
}

/** `request`는 내보내기를 시작한 때, `run`은 서버가 만들기 시작한 때의 자료다. */
export type ExportBasis = "request" | "run";

export type JobStatus =
  | "queued" | "preparing" | "running" | "writing" | "zipping" | "cancelling"
  | "cancelled" | "done" | "partial" | "failed" | "expired";

export type JobAction = "prioritize" | "cancel" | "retry" | "regenerate" | "download" | "errors";

export interface Job {
  jobId: string;
  /** 기본 `"export"` */
  kind?: "export" | "import" | (string & {});
  title?: string;
  /** `statuses`에 등록한 이름도 쓸 수 있다. */
  status: JobStatus | (string & {});
  /** 같은 작업을 다시 시작할 때마다 서버가 키운다. 기본 `0` */
  attempt?: number;
  createdAt?: string;
  finishedAt?: string;
  /** 지나면 받을 수 없다. */
  expiresAt?: string;
  /** 0~1. 모르면 뺀다. */
  progress?: number;
  done?: number;
  total?: number;
  /** 남은 초. 추정할 수 있을 때만 준다. */
  remaining?: number;
  applied?: number;
  excluded?: number;
  /** 앞에서 기다리는 작업의 수 */
  position?: number;
  /** 다른 사용자의 작업이면 그 이름. 있으면 멈추기 전에 한 번 더 묻는다. */
  owner?: string;
  /** 파일에 든 자료의 시각 */
  asOf?: string;
  /** 요청한 때의 자료를 쓰지 못했으면 참이다. */
  basisMissed?: boolean;
  downloads?: { used: number; max: number };
  /** 빠진 것은 상태로 정한다. */
  can?: Partial<Record<JobAction, boolean>>;
  code?: ErrorCode;
}

type JobCall<Answer> = Registered<(request: { jobId: string; requestKey: string }, context: Context) => Promise<Answer>>;
type JobFile = Registered<(request: { jobId: string }, context: Context) => Promise<{ blob: Blob; fileName: string }>>;

/** 바로 답할 수 없는 승인. 간격을 두고 `ticket`과 함께 다시 묻는다. 거절했으면 `APPROVAL_REFUSED`를 던진다. */
export interface ApprovalPending {
  pending: true;
  ticket?: string;
  /** 승인할 사람이나 부서 */
  by?: string;
  /** 다시 물을 때까지의 초. 기본 `5` */
  wait?: number;
}

export interface JobsOptions {
  /** 새것부터 준다. 볼 수 없는 작업은 뺀다. 전체 작업 내역은 `JobQuery`를 함께 보내고 서버가 걸러서 준다. */
  list: Registered<(request: { cursor?: string; limit: number } & JobQuery, context: Context) => Promise<{ jobs: Job[]; next?: string | null; limits?: JobLimits | null }>>;
  /** 진행 중인 작업만 묻는다. 없으면 `list`를 다시 부른다. */
  get?: Registered<(request: { jobIds: string[] }, context: Context) => Promise<{ jobs: Job[] }>>;
  /** 기다리는 작업을 앞으로 옮긴다. 서버가 `can.prioritize`를 참으로 준 작업에만 보인다. */
  prioritize?: JobCall<Job>;
  cancel?: JobCall<Job>;
  retry?: JobCall<Job>;
  regenerate?: JobCall<Job>;
  download?: JobFile;
  /** 뺀 행의 목록 */
  errors?: JobFile;
  /** 앱의 상태 이름과 그것이 뜻하는 공통 상태 */
  statuses?: Record<string, { title: string; as: JobStatus }>;
  /** 저절로 다시 시도하는 횟수. 기본 `3` */
  retries?: number;
  /** 상태를 묻는 간격(ms). 기본 `1500` */
  interval?: number;
  notify?: JobNotifyOptions;
}

/** 끝난 작업을 알리는 길. 같은 결과는 길마다 한 번만 알린다. */
export interface JobNotifyOptions {
  /** `"top"`이나 `"bottom"`이면 창의 모서리에 띄운다. 기본 `true`이고 표 위에 놓는다. */
  toast?: boolean | "top" | "bottom";
  /** 도구 모음의 진행 중인 수와 새 결과의 점. 기본 `true` */
  badge?: boolean;
  /** 브라우저 알림. 보안 연결(HTTPS)에서만 되고 사용자가 작업 목록에서 허용해야 한다. 화면을 보고 있으면 토스트만 띄운다. 기본 `false` */
  browser?: boolean;
  /** 상위 시스템의 알림이나 메일 발송에 잇는다. 셀 값은 없다. */
  send?: Registered<(notice: { jobId: string; kind: string; state: JobStatus; title: string; text: string }) => void>;
}

/** 전체 작업 내역에서 고른 조건. 고르지 않은 것은 없다. */
export interface JobQuery {
  search?: string;
  states?: JobStatus[];
  kinds?: string[];
  /** `"all"`이면 다른 사용자의 작업도 준다. 볼 권한은 서버가 확인한다. */
  scope?: "mine" | "all";
}

/** 서버의 한도와 쓴 양. `rows`와 `files`는 오늘 쓴 양이다. */
export type JobLimits = Partial<Record<"active" | "rows" | "files", { used: number; max: number }>>;

export interface JobCenterOptions extends Pick<GridOptions, "locale" | "region" | "messages" | "theme" | "density" | "motion" | "loading" | "label" | "audit"> {
  jobs?: JobsOptions;
  /** 화면에서 만드는 작업까지 모아 볼 표 */
  grids?: OmgrGridElement[];
  /** 둘 다 주면 고를 수 있다. 처음 것이 기본이다. 기본 `["mine"]` */
  scopes?: ("mine" | "all")[];
}
export interface JobCenter {
  readonly element: HTMLElement;
  refresh(): Promise<void>;
  destroy(): void;
}
/** 전체 작업 내역. 표가 없는 화면에도 놓을 수 있다. */
export function createJobCenter(container: Element, options: JobCenterOptions): Promise<JobCenter>;

export interface CacheOptions {
  /** 직접 만든 저장소의 `remove`는 그 글자로 시작하는 이름을 모두 지운다. */
  /** `"indexed"`는 IndexedDB다. 많은 행을 담을 때 쓴다. */
  store?: "memory" | "session" | "local" | "indexed" | {
    read(name: string): string | null | Promise<string | null>;
    write(name: string, text: string): void | Promise<void>;
    remove(prefix: string): void | Promise<void>;
  };
  /** 기본 `600` */
  seconds?: number;
}

export type ColumnType = "text" | "number" | "date" | "select" | "org" | "user";

/** 기본 언어나 `registerLocale`로 등록한 이름 */
export type Locale = "ko" | "en" | (string & {});

/** 글자 하나이거나 언어마다의 글자. `setLocale`로 바꾸면 함께 바뀐다. */
export type Label = string | Partial<Record<Locale, string>>;

/** 고를 수 있는 값. `parent`는 조직처럼 위아래가 있는 값의 상위 `value`다. */
export interface Choice {
  value: string;
  label: Label;
  parent?: string | null;
}

/** 함수 자리에는 함수나 `register`로 등록한 이름을 넣는다. */
export type Registered<Run> = Run | string;

/** 의미가 있는 다섯 가지 색. 테마마다 읽을 수 있는 색으로 바뀐다. */
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

interface CellInfo<Row> { key: string; row: Row }

export interface RowAction {
  label: string;
  run(): void | Promise<void>;
  disabled?: boolean;
  danger?: boolean;
}

/** `플러그인 id/이름` */
export type PluginName = `${string}/${string}`;
export type PluginRef = PluginName | { kind: PluginName; [option: string]: unknown };

/** 주소가 든 행의 필드. 화면에 두지 않는 필드여도 된다. */
export interface AddressField<Row extends object = Record<string, any>> {
  field: Extract<keyof Row, string>;
}

export type CellKind<Row extends object = Record<string, any>> =
  | "person" | "date" | "datetime" | "number" | "delta" | "progress" | "check" | "file" | "badge"
  | "line" | "bars" | "area" | "winloss"
  | { kind: "badge"; tones?: Record<string, Tone> }
  | { kind: "person"; photo?: AddressField<Row> | Registered<(info: CellInfo<Row>) => string | null | undefined> }
  | { kind: "date" | "datetime"; dateStyle?: "full" | "long" | "medium" | "short"; timeZone?: string }
  | { kind: "number" | "delta"; digits?: number }
  | { kind: "money"; currency: string | ((info: CellInfo<Row>) => string); display?: "symbol" | "code" }
  | { kind: "progress"; max?: number }
  | { kind: "check" }
  | { kind: "file"; open?: Registered<(info: CellInfo<Row> & { value: any }) => void | Promise<void>> }
  | { kind: "link"; href: AddressField<Row> | Registered<(info: CellInfo<Row> & { value: any }) => string | null | undefined>; newTab?: boolean }
  | ActionsCell<Row>
  /** 플러그인이 더한 셀. 나머지 값은 `options`로 받는다. */
  | PluginRef
  | CustomCell<Row, any>
  | { kind: "line" | "bars" | "area" | "winloss"; min?: number; max?: number };

export interface ActionsCell<Row extends object = Record<string, any>> {
  kind: "actions";
  /** 메뉴를 그릴 때와 열 때 부른다. 빈 배열이면 단추를 보이지 않는다. */
  items: Registered<(info: CellInfo<Row>) => RowAction[]>;
}

export interface CustomCellInfo<Row = Record<string, any>> {
  /** 열의 값. 검색 강조, 정렬과 복사는 이 값(과 `format`)을 쓴다. */
  value: any;
  row: Row;
  key: string;
  /** 열 키 */
  column: string;
  /** 셀을 뗄 때 끊긴다. */
  signal: AbortSignal;
  /** 플러그인의 셀에서만 있다. 열의 `cell`에 적은 나머지 값이다. */
  options?: Record<string, any>;
}

/**
 * 앱이 그리는 셀. 화면에 들어올 때 `mount`, 같은 행을 다시 받으면 `update`, 나갈 때 `unmount`를 부른다.
 * `update`가 없으면 떼고 다시 만든다.
 */
export interface CustomCell<Row = Record<string, any>, Instance = any> {
  kind: "custom";
  /** 돌려준 것을 `update`와 `unmount`가 받는다. */
  mount: Registered<(element: HTMLElement, info: CustomCellInfo<Row>) => Instance>;
  update?: Registered<(instance: Instance, info: CustomCellInfo<Row>) => void>;
  unmount?: Registered<(instance: Instance) => void>;
}

/** `(element, props) => 해제 함수` 형식의 함수를 사용자 정의 셀로 바꾼다. 해제 함수는 셀이 사라질 때 마지막 것을 한 번 부른다. */
export function renderWith<Row = Record<string, any>>(
  render: (element: HTMLElement, props: CustomCellInfo<Row>) => void | (() => void),
): CustomCell<Row>;

export interface SplitOptions {
  /** 기본 `"row"`(좌우) */
  direction?: "row" | "column";
  /** 앞쪽의 비율. 기본 `0.5` */
  ratio?: number;
  /** 한쪽의 최소 크기(px). 기본 `120` */
  min?: number;
  /** 끌기, 화살표 키나 두 번 누르기로 비율을 바꾼 뒤 */
  on?: ((ratio: number) => void) | null;
}

export interface Split {
  readonly ratio: number;
  setRatio(ratio: number): void;
  /** 넣은 경계, 클래스와 스타일을 되돌린다. */
  destroy(): void;
}

/** 자식이 둘인 요소에 끌 수 있는 경계를 만든다. */
/**
 * 앱의 화면을 반투명 막과 스피너로 덮는다. `target`이 없으면 전체 화면이다.
 * 돌려준 함수를 부르면 걷는다. 덮는 동안 뒤의 것은 누를 수 없다.
 */
export function showLoading(options?: { target?: HTMLElement | null; text?: string } & LoadingStyle): () => void;
/** 앱 전체의 막과 스피너를 정한다. 표와 `showLoading`에 따로 적은 것이 먼저다. 적지 않은 것은 테마를 따른다. */
export function setLoadingStyle(style?: LoadingStyle): void;
export function createSplit(container: Element, options?: SplitOptions): Split;

/** 열을 묶은 머리글. `children`의 글자는 열 키다. */
export interface ColumnGroup {
  key: string;
  title: Label;
  children: (string | ColumnGroup)[];
  /** 접었을 때 남길 열. 볼 수 없으면 표시할 수 있는 첫 열을 쓴다. */
  representative?: string | null;
  collapsed?: boolean;
  collapsible?: boolean;
}

export interface ColumnLayout {
  title: Label;
  /** 고정 너비(px). 없으면 내용에 맞춘다. */
  width?: number;
  /** 남은 폭을 나누는 비율. `width`와 함께 쓸 수 없다. */
  flex?: number;
  /** 기본 `48` */
  minWidth?: number;
  maxWidth?: number;
  /** 사용자가 너비, 순서, 표시를 바꿀 수 있는지. 기본 `true` */
  resizable?: boolean;
  movable?: boolean;
  hideable?: boolean;
  /** 처음에 숨긴다. */
  hidden?: boolean;
  /** `false`면 한 줄로 보이고 넘친 글자를 줄임표로 표시한다. 기본 `true` */
  wrap?: boolean;
  /** 가로로 움직여도 남길 쪽. 순서는 바꾸지 않고 풀면 원래 자리로 돌아간다. */
  pin?: Side | ColumnPin | null;
}

export type Side = "left" | "right";

export interface ColumnPin {
  side: Side;
  /** 사용자가 풀 수 없다. */
  required?: boolean;
  /** 자리가 모자라면 작은 것부터 잠시 푼다. 기본 `0` */
  priority?: number;
}

/** 고정할 행의 키. 원래 자리에서는 빠진다. */
export interface PinnedRows {
  top?: string[];
  bottom?: string[];
  /** 사용자가 풀 수 없는 행. `top`과 `bottom`에 없으면 위에 고정한다. */
  required?: string[];
  /** `"page"`는 원래 있던 쪽에서만 고정한다. 기본 `"all"` */
  scope?: "all" | "page";
}

/** 표시할 값. 건수, 선택과 셀 이동에는 넣지 않는다. */
export type SummaryValues = Record<string, string | number | null>;

export interface SummaryRow<Row extends object = Record<string, any>> {
  id: string;
  label: Label;
  /** 기본 `"bottom"` */
  position?: "top" | "bottom";
  /** 검색 결과 전체를 받는다. 서버 처리에서는 응답의 `summary[id]`를 쓴다. */
  cells?: Registered<(info: { rows: Row[] }) => SummaryValues>;
}

/** 고정이 차지할 수 있는 크기. 비율과 가운데의 최소 크기 가운데 더 좁은 쪽을 따른다. */
export interface PinLimits {
  /** 기본 `0.7` */
  width?: number;
  /** 머리글을 뺀 높이에 대한 비율. 기본 `0.6` */
  height?: number;
  /** 기본 `200`(px) */
  centerWidth?: number;
  /** 기본 `100`(px) */
  centerHeight?: number;
  /** 개수 한도. 기본은 없다. */
  columns?: number | null;
  rows?: number | null;
}

export interface ColumnOf<Row extends object, Value> extends ColumnLayout {
  /** 셀을 표시하는 방식. 없으면 글자만 보인다. */
  cell?: CellKind<Row>;
  /** 검색, 조건과 정렬에서 값을 다루는 방식. 기본 `"text"` */
  type?: ColumnType;
  /** 숫자 열은 기본 `"end"` */
  align?: "start" | "center" | "end";
  /** 기본 `true`. 서버가 정렬하지 못하는 열은 끈다. */
  sortable?: boolean;
  /** 상세 조건에 쓸 수 있는지. 기본 `true` */
  filterable?: boolean;
  /** 빠른 검색의 대상인지. `text` 열만 기본 `true` */
  searchable?: boolean;
  /** 기본 `true` */
  exportable?: boolean;
  /** 기본은 `exportable`과 같다. */
  printable?: boolean;
  permissions?: ColumnPermissions;
  /** `editing`을 켠 표에서 고칠 수 있는지. 기본 `false` */
  editable?: boolean | Registered<(row: Row) => boolean>;
  /** 열 전체의 식. `=[수량]*[단가]`처럼 적는다. `editable`과 함께 쓸 수 없다. */
  formula?: string | null;
  /** 셀마다 식을 적을 수 있는지. 고칠 수 있는 글자와 숫자 열에만 쓴다. 기본 `false` */
  formulas?: FormulaRule<Row>;
  /** 이 열의 식을 계산하는 방식 */
  numeric?: NumericOptions | null;
  /** 없으면 `type`, `cell`과 `options`에서 정한다. */
  editor?: Editor<Value, Row> | PluginRef;
  /** 정렬할 때 두 값의 순서. 빈 값은 부르지 않고 언제나 뒤에 둔다. 서버 처리에서는 부르지 않는다. */
  compare?: Registered<(one: NonNullable<Value>, other: NonNullable<Value>, rowOne: Row, rowOther: Row) => number>;
  rules?: Rules<Value, Row>;
  /** 행을 복제할 때 값을 옮길지. 없으면 고칠 수 있고 `unique`가 아닌 열을 옮긴다. */
  duplicate?: boolean;
  /** 파일에서 가져올 때의 이름과 규칙. `false`면 가져오지 않는다. */
  import?: boolean | ColumnImport<Value, Row>;
  /** 계층의 상위 행이나 묶음의 줄에 보일 소계 */
  rollup?: GroupKind | Rollup<Row> | null;
  /** 이 열로 묶을 때의 처음 단위, 구간이나 값의 순서. `false`면 묶지 못한다. */
  group?: boolean | { unit?: DateUnit | null; steps?: GroupSteps | null; order?: (string | number | boolean)[] };
  /** 글자 열의 값을 가린다. 서버 처리에서는 서버가 가려서 보내야 한다. */
  mask?: MaskRule | ((value: Value) => string) | null;
  /** `select`, `org`, `user` 열의 조건에서 고를 값 */
  options?: Choice[];
  /** 값이 많을 때 입력한 글자로 찾는다. */
  searchOptions?: Registered<(text: string, context: Context) => Promise<Choice[]>>;
  /** 표시할 문자열을 돌려주는 함수나 `Intl` 표시 설정. HTML로 해석하지 않고 정렬과 조건은 원래 값을 쓴다. */
  format?: Registered<(value: Value, row: Row) => string> | ValueFormat;
}

/** 키마다 그 속성의 타입으로 `format`의 값을 추론한다. */
export type Column<Row extends object = Record<string, any>> = {
  [Key in keyof Row & string]: { key: Key } & ColumnOf<Row, Row[Key]>;
}[keyof Row & string] | (ColumnLayout & { key: string; cell: ActionsCell<Row>; align?: "start" | "center" | "end" });

export type Density = "extraCompact" | "compact" | "standard" | "comfortable" | "large" | number;
/** 기본 테마나 `registerTheme`으로 등록한 이름 */
export type Theme =
  | "omgr-light" | "omgr-dark" | "minimal" | "minimal-dark" | "enterprise" | "enterprise-dark"
  | "spreadsheet" | "spreadsheet-dark" | "modern" | "modern-dark" | "unstyled" | "system" | "inherit"
  | (string & {});

export interface ThemeDefinition {
  /** 생략하면 `mode`에 맞는 `omgr-light`나 `omgr-dark` */
  extends?: Theme;
  mode?: "light" | "dark";
  /** `--omgr-`로 시작하는 CSS 변수. `url(`, `;`, `}` 등이 든 값은 받지 않는다. */
  variables?: Record<`--omgr-${string}`, string>;
}

export interface LocaleDefinition {
  /** 생략하면 `ko` */
  extends?: Locale;
  /** 바꿀 문구만 넣는다. 키는 `messages.js`에 있다. */
  messages?: Record<string, string>;
  /** 그 언어로 쓴 언어 이름 */
  name?: string;
}

/** 숫자의 구분자, 통화와 시각의 시간대. 표시에만 쓴다. */
export interface Region {
  timeZone?: string;
  /** 숫자를 표시할 언어 태그. 생략하면 `locale` */
  number?: string;
  currency?: string;
}

/** 객체 `format`. `date`, `time`, `timeZone`이 있으면 날짜이고 그 밖은 숫자다. */
export type ValueFormat =
  | {
      date?: "full" | "long" | "medium" | "short";
      time?: "full" | "long" | "medium" | "short";
      timeZone?: string;
    }
  | (Omit<Intl.NumberFormatOptions, "style"> & { style?: "decimal" | "currency" | "percent" | "unit" });

export interface FormatStyle {
  tone?: Tone;
  bold?: boolean;
  /** CSS 색. 어두운 테마에서도 읽을 수 있는지 확인한다. */
  color?: string;
  background?: string;
}

/** 목록의 앞이 우선한다. */
export type FormatRule = {
  id: string;
  column: string;
  /** 기본 `"cell"` */
  target?: "cell" | "row";
  enabled?: boolean;
  /** 사용자가 바꾸거나 끌 수 없다. */
  locked?: boolean;
} & (
  | { when: Omit<Rule, "key">; style: FormatStyle }
  | { when: { top: number } | { bottom: number }; style: FormatStyle }
  | { when: { average: "above" | "below" }; style: FormatStyle }
  | { when: "duplicate" | "unique"; style: FormatStyle }
  | { when: (value: any, row: any) => boolean; label: Label; style: FormatStyle }
  | { show: "scale" | "bar"; tone?: Tone }
  | { show: "arrows" | "signals" }
);

/** 사용자에게 여는 설정 */
export interface Settings {
  /** 설정 창의 열 목록. 객체로 주면 항목마다 끈다. 머리글에서 하는 조작은 열의 `hideable`, `resizable`, `movable`로 정한다. */
  columns?: boolean | { visibility?: boolean; width?: boolean; order?: boolean };
  /** 열과 행의 고정. 기본 `true` */
  pins?: boolean;
  density?: Exclude<Density, number>[];
  /** 행 높이를 직접 정할 수 있는 범위(px) */
  rowHeight?: { min: number; max: number } | null;
  theme?: Theme[];
  formats?: boolean;
  /** 사용자가 바꿀 수 있는 단축키. `true`면 모두다. 기본 `false` */
  keys?: boolean | (Command | CommandName)[];
}

/** 열 배치와 표시 설정. 만든 버전의 형식을 그대로 보관했다가 돌려준다. */
export interface GridLayout {
  columns?: unknown;
  /** 고정한 행. 열의 고정은 `columns`에 있다. */
  pins?: { top?: string[]; bottom?: string[]; collapsed?: boolean };
  density?: Density;
  theme?: Theme;
  formats?: unknown[];
  split?: SplitState;
  compare?: Partial<CompareState>;
}

/** 행 비교의 상태. 행은 키만 있고 값과 계산 결과는 없다. */
export interface CompareState {
  open: boolean;
  keys: string[];
  /** 기준 행의 키. 볼 수 있는 기준이 없으면 차이를 계산하지 않는다. */
  base: string | null;
  /** `"columns"`는 비교할 행을 열에, `"rows"`는 줄에 놓는다. */
  orientation: "columns" | "rows";
  highlight: boolean;
  hideSame: boolean;
  difference: boolean;
}

export interface CompareResult extends CompareState {
  /** 지금 볼 수 없는 행 */
  missing: string[];
  items: {
    column: string;
    /** 모든 값이 같다. 막은 값이 하나라도 있으면 `false`다. */
    same: boolean;
    /** `rate`는 1이 100%다. 기준이 0이거나 뺄 수 없으면 `null`이다. */
    cells: { key: string; value: unknown; seen: boolean; differs: boolean; delta: number | bigint | null; rate: number | null }[];
  }[];
}

export interface CompareOptions<Row extends object = Record<string, any>> {
  /** 한 번에 비교할 수. 2~20, 기본 `6` */
  max?: number;
  /** 대상의 이름으로 쓸 열. 기본은 첫 열 */
  title?: string | null;
  /** 비교할 열. 기본은 표에 보이는 열 */
  columns?: string[] | null;
  orientation?: "columns" | "rows";
  highlight?: boolean;
  hideSame?: boolean;
  /** 배열이면 그 숫자 열만 뺀다. 연도나 번호처럼 빼는 뜻이 없는 숫자가 있을 때 쓴다. */
  difference?: boolean | string[];
  /** 서버 처리 표에서 지금 쪽에 없는 행을 받는다. 권한은 서버가 다시 확인한다. */
  loadRows?: Registered<(request: { keys: string[] }, context: Context) => Promise<Row[] | { rows: Row[]; masked?: string[] | Record<string, string[]> }>> | null;
}

export type SplitDirection = "none" | "rows" | "columns" | "both";

/** 한 표를 나눈 상태. 자료의 값은 들어 있지 않다. */
export interface SplitState {
  direction?: SplitDirection;
  /** 왼쪽 영역의 비율. 0보다 크고 1보다 작다. 기본 `0.5` */
  x?: number;
  /** 위쪽 영역의 비율 */
  y?: number;
  /** `"linked"`면 좌우 영역은 세로로, 위아래 영역은 가로로 함께 스크롤한다. 기본 `"each"` */
  scroll?: "each" | "linked";
  /** `"each"`면 열의 너비와 표시 여부를 영역마다 따로 둔다. 기본 `"shared"` */
  columns?: "shared" | "each";
  /** `columns: "each"`일 때 둘째 영역부터의 열 배치 */
  others?: unknown[];
}

export interface SplitViewOptions extends Omit<SplitState, "others"> {
  /** 사용자가 툴바에서 나누고 합치게 한다. 기본 `true` */
  user?: boolean;
}

export interface Filter {
  key: string;
  label: Label;
  options: Choice[];
  /** 값을 고를 때까지 조회하지 않는다. */
  required?: boolean;
  /** 브라우저 처리에서 행이 조건에 맞는지 정한다. 서버 처리에서는 부르지 않는다. */
  test?: Registered<(row: any, value: string) => boolean>;
  /** `test` 대신 모든 행을 한 번에 본다. 행마다 참이나 0이 아닌 수를 돌려준다. 경계를 넘는 비용이 큰 WebAssembly에 알맞다. */
  testAll?: Registered<(rows: readonly any[], value: string) => ArrayLike<boolean | number>>;
}

/** 상위 표에서 고른 행의 내역만 보인다. 상위를 받기 전에는 조회하지 않는다. */
export interface ParentLink {
  /** 상위 행의 키가 든 열이나 필드. 서버 처리에서는 `filters`의 이름이다. */
  column: string;
  /** 상위 여럿의 내역을 함께 보인다. 서버에는 키의 JSON 배열을 보낸다. */
  many?: boolean;
  /** 상위를 고르기 전의 안내 */
  empty?: Label;
}

export type Operator =
  | "contains" | "equals" | "startsWith" | "endsWith" | "notContains"
  | "gte" | "lte" | "gt" | "lt" | "between"
  | "onOrBefore" | "onOrAfter" | "in" | "empty" | "notEmpty";

export interface Rule {
  key: string;
  op: Operator;
  value?: string | number;
  /** `between`의 끝 값 */
  to?: string | number;
  /** `in`의 값 */
  values?: string[];
  /** 조직 열에서 하위까지 찾는다. */
  includeChildren?: boolean;
}

export type Condition = { all: Condition[] } | { any: Condition[] } | Rule;

/** 검색 조건. 페이지는 들어 있지 않다. */
export interface Query {
  search: string;
  filters: Record<string, string>;
  condition: Condition | null;
  /** 앞이 우선한다. */
  sort: Sort[];
}

/** 복귀할 때 `initialState`로 돌려주는 상태. 메모리에만 보관한다. */
/** 펼친 행. `depth`단계까지 펼치되(`null`이면 모두) `except`의 행은 반대다. */
export interface TreeState {
  depth: number | null;
  except: string[];
}

export type TreeMatch = "path" | "only" | "subtree";
export type TreeSort = "siblings" | "roots" | "children" | "flat" | "given" | (Sort | Sort[])[];

/** 행의 계층 정보. `rows`와 같은 순서로 준다. */
export interface TreeNode {
  /** 상위 행의 키. 최상위면 `null` */
  parent?: string | null;
  /** 하위 행의 수. 모르면 뺀다. */
  children?: number;
  /** 고를 수 있는 맨 아래 행의 수 */
  leaves?: number;
  /** `false`면 찾은 행까지의 경로를 보이려고 더한 행이다. */
  matched?: boolean;
  /** 서버가 계산한 소계 */
  rollup?: Record<string, unknown>;
  /** 묶음의 줄이면 그 묶음. 행 키도 이 `key`다. */
  group?: { key: string; level: number; token: string | null };
  /** 보이는 행을 서버가 펴 줄 때만 쓴다. 단계는 0부터 센다. */
  depth?: number;
  open?: boolean | null;
}

/** `loadPage`의 요청에 더하는 계층의 조건 */
export interface TreeRequest {
  page: "roots" | "rows" | "children";
  /** 함께 받고 싶은 단계 수. `null`이면 모두 */
  depth?: number | null;
  match: TreeMatch;
  sort: TreeSort;
  /** `page`가 `rows`일 때만 있다. 이 단계의 행은 펼치지 않는다. `null`이면 제한이 없다. */
  maxDepth?: number | null;
  /** `page`가 `rows`일 때만 있다. */
  open?: TreeState;
  /** 값으로 묶었을 때만 있다. 묶음의 줄은 `rows`에 그 키만 담고 `nodes`에 `group`을 적는다. */
  group?: GroupRequest;
  /** 묶음마다 낼 집계 */
  measures?: GroupMeasure[];
}

/** 행 하나를 부모 아래의 한 자리로 옮기는 일 */
export interface RowMove {
  key: string;
  /** `null`이면 최상위다. */
  parent: string | null;
  /** `null`이면 순서는 정하지 않고 부모만 바꾼다. 열로 정렬했거나 `reorder: false`일 때다. */
  place: "first" | "last" | "before" | "after" | null;
  /** `"before"`와 `"after"`가 기준으로 삼는 형제의 키 */
  near: string | null;
}
export interface RowMoveDetail {
  source: "user" | "api";
  action: "move" | "undo" | "redo";
  keys: string[];
  moves: RowMove[];
}
export interface TreeMoveOptions<Row extends object = Record<string, any>> {
  /** 다른 부모로 옮길 수 있는지. 기본 `true` */
  into?: boolean;
  /** 형제 사이의 순서를 바꿀 수 있는지. 기본 `true` */
  reorder?: boolean;
  /** 옮기기 전에 물을지. `"parent"`면 부모가 바뀔 때만 묻는다. 기본 `"parent"` */
  confirm?: boolean | "parent";
  /** 옮길 수 있으면 `true`, 아니면 `false`나 까닭을 돌려준다. */
  can?: Registered<(request: { keys: string[]; rows: (Row | null)[]; parent: string | null; parentRow: Row | null; place: RowMove["place"]; near: string | null }) => boolean | string>;
  /**
   * `moves`를 차례로 저장한다. 되돌리기와 다시 하기도 같은 함수를 부른다. 서버 처리에는 꼭 있어야 한다.
   * 업무 규칙으로 거절하면 `{ refused: "까닭" }`을 돌려준다. `undo`에는 제자리로 돌리는 이동을 담는다. 없으면 화면이 아는 자리를 쓴다.
   */
  save?: Registered<(request: { moves: RowMove[]; keys: string[]; action: RowMoveDetail["action"] }, context: Context) => Promise<{ refused?: string; undo?: RowMove[] } | void>>;
}
/** 한 단계의 모양과 동작. 적지 않은 열은 원래대로 보인다. */
export interface TreeLevel<Row extends object = Record<string, any>> {
  /** 열마다 바꿀 것. `false`면 이 단계에서 그 열을 비워 둔다. 값을 감추는 권한은 아니므로 볼 수 없는 값은 보내지 않아야 한다. */
  columns?: Record<string, false | Partial<Pick<ColumnOf<Row, any>, "cell" | "editable" | "editor" | "rules" | "format" | "align" | "options" | "searchOptions" | "permissions">>>;
  /** 이 단계의 행에서 막을 동작. 표나 열에서 막은 것을 풀지는 못한다. */
  permissions?: Partial<Record<"detail" | "copy" | "select" | "reveal" | "edit" | "delete", boolean>>;
}
export interface TreeOptions<Row extends object = Record<string, any>> {
  /** 상위 행의 키가 든 필드. `parent`, `children`, `path` 가운데 하나만 쓴다. */
  parent?: string;
  /** 하위 행의 배열이 든 필드 */
  children?: string;
  /** 자기까지의 경로가 든 필드 */
  path?: string;
  /** 경로에서 단계를 나누는 글자. 기본 `"/"` */
  separator?: string;
  /** 계층을 보일 열. 없으면 첫 열 */
  column?: string | null;
  /** 서버 처리에서 하위 행을 받는 때. 숫자면 그 단계까지 미리 받는다. 기본 `"expand"` */
  load?: "expand" | "all" | number;
  /** 쪽을 나누는 기준. 한 목록으로 보는 방식에서는 언제나 `"rows"`다. 기본 `"roots"` */
  page?: "roots" | "rows" | "children";
  /** 기본 `50` */
  childPageSize?: number;
  maxDepth?: number | null;
  /** 처음 펼칠 단계 수. `true`면 모두. 기본 `0` */
  expanded?: number | boolean;
  /** 하나를 펼치면 같은 단계의 다른 행을 접는다. */
  accordion?: boolean;
  /** 모두 펼칠 때의 한도. 서버 처리의 기본은 `1000`, 브라우저 처리는 없다. */
  expandLimit?: number | null;
  match?: TreeMatch;
  sort?: TreeSort;
  /** `"shown"`은 보이는 하위 행, `"all"`은 모든 하위 행을 함께 고른다. 기본 `"single"` */
  select?: "single" | "shown" | "all";
  /** 하위 행의 수를 보일지. 기본 `true` */
  counts?: boolean;
  /** 끌기와 명령으로 행을 옮길 수 있는지. 기본 `false` */
  move?: boolean | TreeMoveOptions<Row>;
  /** 단계마다 다른 셀, 편집기, 서식과 권한. 맨 위 단계부터 적고, 더 깊은 행은 마지막 것을 쓴다. */
  levels?: TreeLevel<Row>[];
  /** 그 행에 쓸 `levels`의 순번. 없으면 깊이를 쓴다. */
  levelOf?: Registered<(info: { key: string; row: Row | undefined; depth: number }) => number>;
  /** 행 이름 앞의 아이콘. `"folder"`는 하위 행이 있으면 폴더, 없으면 문서다. */
  icon?: "folder" | Registered<(info: { key: string; row: Row; depth: number; open: boolean; count: number | null }) => Node | string | null | undefined>;
  /** 부모와 하위 행을 잇는 선. 기본 `false` */
  lines?: boolean;
  /** 표 위에 현재 행까지의 경로를 보일지. 기본 `false` */
  trail?: boolean;
  /** 높이를 정한 표에서 위로 지나간 상위 행을 머리글 아래에 남길지. 다섯 단계까지다. 기본 `false` */
  stick?: boolean;
  loadChildren?: Registered<(request: { parentKey: string; offset: number; limit: number; depth: number | null; query: Query; match: TreeMatch; sort: TreeSort }, context: Context) => Promise<ChildrenResult<Row>>>;
  loadLeaves?: Registered<(request: { parentKeys?: string[] | null; keys?: string[]; match: TreeMatch; query: Query }, context: Context) => Promise<{ leaves: { key: string; parents: string[] }[] }>>;
}

export interface ChildrenResult<Row extends object = Record<string, any>> {
  rows: Row[];
  nodes?: TreeNode[];
  /** 이 상위 행의 하위 행 수 */
  total: number;
  masked?: string[] | Record<string, string[]>;
  access?: Record<string, RowAccess> | null;
  columns?: string[] | null;
  permissions?: Partial<Permissions> | null;
}

/** 날짜를 묶는 단위. `"fiscal"`은 회계연도다. */
export type DateUnit = "year" | "half" | "quarter" | "month" | "week" | "day" | "weekday" | "hour" | "fiscal";
/** 숫자 구간. 시작값은 넣고 끝값은 뺀다. */
export type GroupSteps = "auto" | { parts: number } | { size: number; from?: number } | { edges: number[] } | { percentile: number };
export interface GroupBy {
  key: string;
  /** 날짜 열의 기본은 `"month"`. `null`이면 값 그대로 묶는다. */
  unit?: DateUnit | null;
  steps?: GroupSteps | null;
  direction?: "asc" | "desc";
  /** 앞에 둘 값의 순서 */
  order?: (string | number | boolean)[];
}
export type Subtotal = "top" | "bottom" | "both" | "collapsed" | "none";
export interface GroupState {
  by: Required<GroupBy>[];
  subtotal: Subtotal;
}
export type GroupKind =
  | "sum" | "avg" | "min" | "max" | "count" | "rows" | "median" | "stdev" | "variance" | "stdevAll" | "varianceAll"
  | "distinct" | "duplicates" | "share" | "shareParent" | "first" | "last";
/** 값으로 행을 묶는다. `tree`와 함께 쓰지 못한다. */
export interface GroupOptions {
  /** 처음 기준. 바깥 단계부터 적는다. */
  by?: (string | GroupBy)[];
  /** 기본 `"top"` */
  subtotal?: Subtotal;
  /** 처음 펼칠 단계. `true`면 모두. 기본 `0` */
  expanded?: number | boolean;
  /** 표 위에 묶는 기준의 영역을 보인다. 기본 `true` */
  area?: boolean;
  /** 사용자가 기준을 바꿀 수 있다. 기본 `true` */
  user?: boolean;
  accordion?: boolean;
  /** 브라우저 처리의 기본은 `"all"`. 서버 처리는 `loadLeaves`를 연결했을 때만 `"all"`을 쓴다. */
  select?: "all" | "shown";
  /** 한 주를 시작하는 요일. 월요일이 `1`이고 기본이다. */
  weekStart?: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** 회계연도를 시작하는 날. `"MM-DD"`, 기본 `"01-01"` */
  fiscalStart?: string;
  loadLeaves?: TreeOptions["loadLeaves"];
}

/** 서버 처리에 보내는 묶기. 응답의 `nodes`에 묶음의 줄을 함께 싣는다. */
export interface GroupRequest {
  by: { key: string; unit?: DateUnit; steps?: { auto: number } | { every: { size: number; from: number } } | { edges: number[] } | { percentile: number }; descending: boolean; order?: string[] }[];
  calendar: { weekStart: number; fiscalMonth: number; fiscalDay: number; offsets: [number, number][] };
}
export interface GroupMeasure {
  key: string;
  kind: GroupKind | "values";
}

/** 계층형 표에 쓸 수 있는 소계. 숫자 열에만 쓴다. */
export type RollupKind = "sum" | "avg" | "min" | "max" | "count";
/** 상위 행의 셀에 보이는 소계. 원본 값은 바꾸지 않는다. */
export interface Rollup<Row extends object = Record<string, any>> {
  /** 함수에는 원본 값이 정렬한 차례로 온다. 묶음에서는 `row`가 비어 있다. */
  kind: GroupKind | ((values: any[], info: { key: string; row: Row }) => unknown);
  /** 계층에만 쓴다. 기본 `"descendants"` */
  scope?: "descendants" | "children" | "leaves" | "shown" | "matched";
  /** 계층에만 쓴다. 그 행에 적힌 값도 넣는다. 기본 `false` */
  own?: boolean;
}

export interface GridState extends Query {
  version: 2;
  page: number;
  pageSize: number;
  /** `all`이 참이면 검색 결과 전체를 고른 것이고 `keys`는 제외한 행이다. */
  selection: { all: boolean; keys: string[] };
  /** `paging: "cursor"`에서 둘째 구간부터 `page`까지의 시작 커서. 저장한 보기에는 넣지 않는다. */
  cursors?: string[];
  /** 맨 위에 보이던 행의 순번. 0부터 센다. */
  scroll?: { row: number };
  /** 상세를 연 셀. `openDetail`이 받는 상태에만 있고, 이 상태로 만든 표는 그 셀로 초점을 돌린다. */
  cell?: { key: string; column: string };
  layout?: GridLayout;
  tree?: TreeState;
  group?: GroupState;
  /** 차트에서 고른 항목의 조건. 사용자가 적은 `condition`과 따로 있고 함께 적용한다. */
  focus?: Condition | null;
  /** 차트를 붙였을 때의 구성. `omgr/charts`의 `ChartState`다. */
  chart?: Record<string, unknown>;
}

/** 예전 형식의 상태. 자동으로 바꿔 읽는다. */
export interface GridStateV1 {
  version: 1;
  search: string;
  filters: Record<string, string>;
  sort: Sort | null;
  page: number;
  pageSize: number;
  selectedKeys: string[];
}

export interface PageRequest extends Query {
  /** 화면에서 센 조회 번호 */
  requestId: number;
  /** 한 목록으로 보는 방식에서는 구간 번호다. */
  page: number;
  pageSize: number;
  /** `paging: "cursor"`에서만 있다. 앞 구간의 답이 준 `next`이고 첫 구간이면 `null`이다. */
  cursor?: string | null;
  /** 고정한 행. 지금도 볼 수 있는 것을 `pinned`로 돌려준다. */
  pinnedKeys?: string[];
  /** `tree` 옵션이 있을 때만 있다. */
  tree?: TreeRequest;
  /** `cache`에 보관한 응답이 있다. 자료와 권한이 그대로면 `UnchangedResult`로 답할 수 있다. */
  cached?: { resultId: string };
}

/** 보관한 행을 그대로 써도 된다는 답. 열이나 권한이 보관할 때와 다르면 다시 조회한다. */
export interface UnchangedResult {
  unchanged: true;
  resultId?: string;
  columns?: string[] | null;
  /** `egress`는 서버가 정한 반출의 제한이다. 옵션의 `egress`와 함께 쓰며 더 좁은 쪽을 따른다. */
  permissions?: (Partial<Permissions> & { egress?: EgressOptions }) | null;
  masked?: string[] | Record<string, string[]>;
  access?: Record<string, RowAccess> | null;
}

export interface PageResult<Row extends object = Record<string, any>> {
  rows: Row[];
  /** 권한을 적용한 전체 건수 */
  total: number;
  page: number;
  pageSize: number;
  resultId: string;
  /** 이 사용자가 볼 수 있는 열 키. 없으면 모든 열 */
  columns?: string[] | null;
  /** 옵션의 권한과 함께 적용한다. 하나라도 `false`면 막는다. */
  /** `egress`는 서버가 정한 반출의 제한이다. 옵션의 `egress`와 함께 쓰며 더 좁은 쪽을 따른다. */
  permissions?: (Partial<Permissions> & { egress?: EgressOptions }) | null;
  /** 가려서 보낸 열이나 행 키마다의 열. 없으면 `mask`를 준 열을 모두 가린 것으로 본다. */
  masked?: string[] | Record<string, string[]>;
  /** 행 키마다의 판정. 막지 않은 행은 적지 않는다. */
  access?: Record<string, RowAccess> | null;
  /** 요청의 `pinnedKeys` 가운데 조건과 권한에 맞는 행. 없으면 지금 받은 행에 있는 것만 고정해 보인다. */
  pinned?: Row[];
  /** `pinned`마다 검색 결과에서의 순번. 0부터 센다. */
  pinnedAt?: number[];
  /** 요약 행의 `id`마다 열의 값 */
  summary?: Record<string, SummaryValues>;
  /** 검색 결과 전체의 집계. 옵션의 `aggregates`에 적은 열만 쓴다. */
  aggregates?: Totals | null;
  /** 계층형 표에서 `rows`마다의 계층 정보 */
  nodes?: TreeNode[];
  /** 묶은 표에서 이 쪽보다 앞에 줄이 있는 상위 묶음. 바깥의 것이 먼저다. 주지 않으면 이어지는 묶음의 아래쪽 소계가 보이지 않는다. */
  above?: TreeNode[];
  /** 모든 단계의 건수. `total`이 최상위 행의 수일 때 준다. */
  matched?: number;
}

/** `paging: "cursor"`에서 `loadPage`가 돌려주는 답. 전체 건수를 몰라도 된다. */
export interface CursorResult<Row extends object = Record<string, any>>
  extends Omit<PageResult<Row>, "total" | "page" | "pageSize" | "resultId" | "nodes" | "above" | "matched"> {
  /** 다음 구간의 커서. 끝이면 `null`이다. 끝이 아니면 `rows`를 `pageSize`만큼 채워야 한다. */
  next: string | null;
  /** 알면 준다. 끝까지 받으면 표가 센 건수를 쓴다. */
  total?: number | null;
  page?: number;
  pageSize?: number;
  resultId?: string;
}

export interface PrepareRequest {
  /** `exporting`을 켜지 않았으면 `"all"`과 `"selected"`뿐이다. */
  scope: ExportScope;
  query: Query;
  /** 고른 행이나 `"page"`, `"cells"`의 행. 검색 결과 전체를 골랐거나 `scope`가 `"all"`, `"everything"`이면 `null`이다. */
  keys: string[] | null;
  /** 검색 결과 전체를 고른 뒤 뺀 행. 그 밖에는 `null`이다. */
  excludedKeys: string[] | null;
  columns: string[];
  resultId: string;
  /** 아래는 `exporting`을 켰을 때만 있다. */
  format?: FileFormat;
  values?: "raw" | "display";
  options?: { header?: boolean; csv?: ExportOptions["csv"]; json?: ExportOptions["json"]; xlsx?: { keep?: ExportKeep } };
  reason?: string;
  split?: Omit<ExportSplit, "by" | "choices"> & { by?: { key: string; unit: DateUnit | null } };
  /** 마지막에 합계 행을 넣는다. */
  totals?: boolean;
  basis?: ExportBasis;
}

export type Requirement = "approval" | "reason";

export interface PrepareResult {
  confirmationId: string;
  count: number;
  columns: string[];
  requires?: Requirement[];
}

export interface StartRequest {
  /** 통신 재시도에는 같은 값을 다시 보낸다. */
  requestKey: string;
  confirmationId: string;
  approval?: string;
}

export interface ExportJob {
  jobId: string;
  status: JobStatus;
  /** 0~1. 모르면 뺀다. */
  progress?: number | null;
  code?: ErrorCode | null;
}

export interface Context {
  signal: AbortSignal;
}

export interface LoadContext extends Context {
  /** 0~1. 아는 만큼만 알린다. */
  progress(value: number): void;
}

export type StateName = "empty" | "noMatch" | "denied" | "serverError" | "offline" | "needsInput";

export interface StateContent {
  icon?: string;
  title?: string;
  description?: string;
  action?: { label: string; run: Registered<() => void> };
  /** 아이콘 자리에 넣을 요소를 돌려준다. */
  render?: Registered<(info: { situation: StateName }) => Node | string>;
}

/**
 * 다른 시스템의 스피너. 그쪽 문서에 있는 HTML과 CSS를 그대로 붙여 넣는다.
 * 그리는 데 쓰는 요소만 남기고 스크립트와 이벤트 속성은 뺀다.
 */
export interface SpinnerMarkup {
  html: string;
  /** 이 스피너 안에서만 쓰인다. 적지 않으면 페이지에 이미 있는 클래스를 쓴다. */
  css?: string;
}

/** 기다리는 자리를 덮는 막과 스피너의 모양 */
export interface LoadingStyle {
  /** 고리, 점, 막대, 번지는 원, 다른 시스템의 HTML과 CSS나 앱이 만든 요소. 기본 `"ring"` */
  spinner?: "ring" | "dots" | "bars" | "pulse" | SpinnerMarkup | (() => Node) | null;
  /** 막의 기준 색. CSS 색이면 무엇이든 된다. */
  dimColor?: string | null;
  /** 막의 짙기. 0이면 비치고 1이면 뒤가 보이지 않는다. */
  dimOpacity?: number | null;
}
export type LoadingMode = "skeleton" | "spinner" | "progress" | "bar" | "keep" | (() => Node | string);

/** 명령 이름. 이동은 `move…`, 범위를 늘리는 이동은 `extend…`다. */
export type Move =
  | "Up" | "Down" | "Left" | "Right" | "Next" | "Previous" | "RowStart" | "RowEnd"
  | "First" | "Last" | "PageUp" | "PageDown" | "EdgeUp" | "EdgeDown" | "EdgeLeft" | "EdgeRight";
/** 셀 이동과 관계없는 명령. 툴바, 메뉴, 단축키와 `runCommand`가 함께 쓴다. */
export type GridCommand =
  | "refresh" | "focusSearch" | "resetQuery" | "conditions" | "settings" | "views" | "help" | "import" | "export" | "print"
  | "jobs" | "chart" | "cards" | "split" | "compare" | "compareRow" | "nextPane" | "previousPane" | "copy" | "copyWithTitles" | "maximize" | "fullscreen"
  | "sortAscending" | "sortDescending" | "clearSort" | "filterByValue"
  | "pinColumnLeft" | "pinColumnRight" | "unpinColumn" | "hideColumn" | "fitColumn" | "resetColumn"
  | "pinRowTop" | "pinRowBottom" | "unpinRow" | "openDetail" | "copyLink" | "toggleRow"
  | "editCell" | "saveChanges" | "discardChanges" | "revertCell" | "addRow" | "deleteRows" | "restoreRows"
  | "addRowAbove" | "addRowBelow" | "addRowLast" | "duplicateRows"
  | "cut" | "paste" | "clearCells" | "fillDown" | "fillRight" | "undo" | "redo" | "find" | "replace"
  | "moveRowsUp" | "moveRowsDown" | "indentRows" | "outdentRows" | "holdRows" | "dropRowsInto" | "dropRowsAfter"
  | "expandAll" | "collapseAll" | "expandRow" | "collapseRow" | "expandBranch" | "collapseBranch"
  | "pasteFormulas" | "recalculate"
  | "groupColumn" | "ungroupColumn" | "clearGroups";

/** 명령의 이름. 뒤의 것은 `commands`에 더한 이름이다. */
export type CommandName = GridCommand | (string & {});

export interface CommandContext {
  source: "user" | "api";
  /** 고른 행. 검색 결과 전체를 골랐으면 비어 있고 `all`이 참이다. */
  keys: string[];
  all: boolean;
  /** 메뉴를 연 자리나 현재 셀 */
  key: string | null;
  column: string | null;
}

export interface CustomCommand {
  label: Label;
  icon?: string | null;
  run: Registered<(context: CommandContext) => void | Promise<unknown>>;
  enabled?: ((context: CommandContext) => boolean) | null;
  /** `interaction: "readonly"`에서도 쓸 수 있다. */
  readonly?: boolean;
}

export type ToolbarPlace = { align?: "start" | "center" | "end"; show?: "icon" | "text" | "both" };
export type ToolbarItem =
  | "|"
  | CommandName
  | (ToolbarPlace & { command: CommandName })
  | (ToolbarPlace & { menu: Label; icon?: string; items: (CommandName | { command: CommandName })[] })
  | (ToolbarPlace & { render: (context: Context & { locale: string }) => Node | string });

export type MenuItem =
  | "|"
  | CommandName
  | { label: Label; icon?: string; disabled?: boolean; danger?: boolean; /** `interaction: "readonly"`에서도 쓸 수 있다. */ readonly?: boolean; run: () => void | Promise<unknown> }
  | { label?: Label; menu?: Label; icon?: string | null; items: MenuItem[] };

export type LayoutName = "simple" | "list" | "management" | "spreadsheet" | "analytics" | "dashboard" | "compact" | "custom";
export interface LayoutOptions {
  /** 기본 `"list"` */
  preset?: LayoutName;
  title?: Label | null;
  description?: Label | null;
  areas?: {
    title?: boolean; search?: boolean; chips?: boolean; status?: boolean;
    toolbar?: boolean | "top" | "bottom"; count?: boolean | "top" | "bottom"; pager?: boolean | "top" | "bottom";
  };
}

export type PanelName = "detail" | "columns" | "conditions" | "views" | "jobs";
export interface PanelOptions {
  items?: (PanelName | {
    id: string; title: Label; icon?: string | null;
    render: (context: Context & { keys: string[]; all: boolean; locale: string }) => Node | string | Promise<Node | string>;
  })[];
  side?: "left" | "right";
  /** 240px부터 표의 절반까지. 기본 `320` */
  width?: number;
  open?: string | null;
  /** 표가 900px보다 좁으면 언제나 겹친다. 기본 `"push"` */
  mode?: "push" | "over";
}

export type ViewScope = "private" | "group" | "public" | "common";
export interface ViewInfo {
  id: string;
  name: string;
  scope: ViewScope;
  groups?: string[];
  owner?: string;
  editable: boolean;
}
/** 저장할 설정. 만든 버전의 형식을 그대로 보관했다가 돌려준다. */
export interface ViewSettings {
  version: number;
  [name: string]: unknown;
}
export type PresetKind = "print" | "export";
/** 인쇄나 파일의 설정. 행의 값, 조건, 미리보기와 내보내는 이유는 담지 않는다. */
export interface Preset {
  id: string;
  name: string;
  /** `"shared"`는 관리자가 정한 공통 프리셋이다. */
  scope: "private" | "shared";
  /** 거짓이면 고르거나 복제만 할 수 있다. 기본 `true` */
  editable?: boolean;
  /** 저장소가 정한 판. 저장할 때 그대로 돌려받아 그사이 바뀌었는지 견준다. */
  revision?: string;
  /** 설정의 판. 이 화면이 모르는 새 판이면 쓰지 않는다. */
  version: number;
  /** 저장할 때 고를 수 있던 열과 고른 열. 지금의 열과 견줘 없어진 열을 뺀다. */
  columns: { known: string[]; chosen: string[] };
  settings: Record<string, any>;
}
export interface PresetStore {
  /** 내 프리셋과 공통 프리셋. 볼 수 없는 열의 이름은 빼고 보낸다. */
  list(request: { kind: PresetKind }, context: Context): Promise<{ presets: Preset[] }>;
  /** 새 프리셋이면 `id`가 null이다. 그사이 바뀌었으면 `CONFLICT`를 던진다. */
  save(request: Omit<Preset, "id" | "editable"> & { kind: PresetKind; id: string | null }, context: Context): Promise<{ id: string; revision?: string; editable?: boolean }>;
  remove(request: { kind: PresetKind; id: string }, context: Context): Promise<void>;
}
export interface PresetOptions {
  /** 기본 `"local"` */
  store?: "local" | PresetStore;
  /** 저장할 수 있는 범위. `"shared"`는 앱의 저장소에서만 쓴다. 기본 `["private"]` */
  scopes?: ("private" | "shared")[];
}

export interface ViewStore {
  list(context: Context): Promise<{ views: ViewInfo[]; defaultId: string | null }>;
  /** 받는 사람이 볼 수 없는 열의 이름과 조건값은 빼고 보낸다. 조건을 뺐으면 `blocked`를 참으로 두어 조회를 멈추게 한다. */
  read(request: { id: string }, context: Context): Promise<{ view: ViewInfo; settings: ViewSettings; blocked?: boolean }>;
  /** 새 보기면 `id`가 null이다. 원본이 바뀌었으면 `CONFLICT`를 던진다. */
  save(request: { id: string | null; name: string; scope: ViewScope; groups?: string[]; settings: ViewSettings }, context: Context): Promise<ViewInfo>;
  remove(request: { id: string }, context: Context): Promise<void>;
  setDefault(request: { id: string | null }, context: Context): Promise<void>;
}
export interface ViewOptions {
  /** `"local"`은 `storage`가 있어야 하고 `"private"`만 쓴다. 기본 `"local"` */
  store?: "local" | ViewStore;
  /** 저장할 항목. 끈 항목은 전에 저장한 값도 읽지 않는다. */
  save?: Partial<Record<"widths" | "visibility" | "pins" | "sort" | "query" | "pageSize" | "density" | "groups" | "tree" | "grouping" | "chart" | "split" | "compare", boolean>>;
  scopes?: ViewScope[];
  groups?: { value: string; label: Label }[];
}

/** 바꿔 쓸 화면 요소. 적지 않은 것은 기본 요소를 쓴다. */
export interface ComponentControl {
  element: HTMLElement;
  set?(changes: Record<string, any>): void;
  dispose?(): void;
}
export interface Components {
  button?(props: { label: string; icon: string | null; show: "icon" | "text" | "both"; className: string; run: (event: Event) => void }): ComponentControl;
  /** `input`은 글자를 받는 요소다. 빼면 `element`나 그 안의 `<input>`을 쓴다. */
  input?(props: { label: string; placeholder: string; className: string; attributes: Record<string, string> }): ComponentControl & { input?: HTMLInputElement };
  select?(props: { label: string; value: string; options: { value: string; label: string }[]; change: (value: string) => void }): ComponentControl;
  dialog?(props: { label: string; content: Node; close: () => void; closeLabel: string }): ComponentControl;
  /** 끝난 작업을 알리는 `job`에는 단추로 보일 `actions`가 있다. */
  toast?(props: { text: string; kind: "notice" | "job"; actions?: { label: string; run: () => void }[] }): void;
}

export type Interaction = "standard" | "spreadsheet" | "readonly" | "data-entry" | "custom";

export type Command =
  | `move${Move}` | `extend${Move}`
  | "selectAll" | "selectColumn" | "selectRow" | "toggleRow" | "copy" | "clear" | "openDetail";

/** 자료를 주는 방법. 하나만 넣는다. */
export type Source<Row extends object> =
  | { rows: Row[]; loadRows?: undefined; loadPage?: undefined }
  | { loadRows: Registered<(context: LoadContext) => Promise<Row[]>>; rows?: undefined; loadPage?: undefined }
  | {
      loadPage: Registered<(request: PageRequest, context: LoadContext) => Promise<PageResult<Row> | CursorResult<Row> | UnchangedResult>>;
      rows?: undefined;
      loadRows?: undefined;
    };

export type GridOptions<Row extends object = Record<string, any>> = CommonOptions<Row> & Source<Row>;

/** `setOptions`에 넣을 것. 플러그인은 `use`와 `disablePlugin` 등으로 바꾼다. */
export type OptionsPatch<Row extends object = Record<string, any>> = Partial<Omit<CommonOptions<Row>, "plugins" | "initialState">> & {
  rows?: Row[];
  loadRows?: Registered<(context: LoadContext) => Promise<Row[]>>;
  loadPage?: Registered<(request: PageRequest, context: LoadContext) => Promise<PageResult<Row> | CursorResult<Row> | UnchangedResult>>;
};

interface CommonOptions<Row extends object> {
  plugins?: PluginEntry[];
  parent?: ParentLink | null;
  columns: Column<Row>[];
  /** 행의 고유 키가 있는 속성. 기본 `"key"` */
  rowKey?: string;
  label?: Label;
  columnGroups?: ColumnGroup[];
  /** 기본 `"omgr-light"` */
  theme?: Theme;
  region?: Region | null;
  /** 이름이나 행 높이(px). 기본 `"standard"`, `enterprise`와 `spreadsheet` 테마는 `"compact"`, `modern` 테마는 `"comfortable"` */
  density?: Density;
  /** `"fixed"`는 한 줄만 보이고 나머지를 줄임표로 표시한다. 기본 `"auto"` */
  rowSizing?: "auto" | "fixed";
  /** 숫자는 px, `"parent"`는 상위 영역의 높이. 머리글을 남기고 표 안에서 스크롤한다. 기본 `"auto"` */
  height?: "auto" | "parent" | "fill" | number;
  /** `height: "fill"`일 때 창 아래쪽에 남길 간격(px). 기본 `16` */
  bottomGap?: number;
  minHeight?: number | null;
  /** `height: "auto"`에 주면 이보다 길 때 표 안에서 스크롤한다. */
  maxHeight?: number | null;
  /** 아래쪽 경계를 끌어 높이를 바꾼다. 기본 `false` */
  resizableHeight?: boolean;
  layout?: LayoutName | LayoutOptions;
  toolbar?: { items?: ToolbarItem[]; show?: "icon" | "text" | "both" };
  commands?: Record<string, CustomCommand>;
  /** 이름의 아이콘을 바꾼다. 글자는 텍스트로만 넣는다. */
  icons?: Record<string, string | (() => Node)>;
  components?: Components;
  panel?: PanelOptions | false | null;
  /** 상세 패널의 내용. 없으면 볼 수 있는 열의 이름과 값을 보인다. */
  renderDetail?: Registered<(request: { key: string; row: Row }, context: Context) => Node | string | Promise<Node | string>>;
  /** 저장한 보기. 기본은 쓰지 않는다. */
  views?: ViewOptions | false | null;
  /** 인쇄와 파일의 설정을 이름 붙여 저장한다. `true`면 `storage`의 사용자와 메뉴마다 이 기기에 저장한다. */
  presets?: boolean | PresetOptions | null;
  /** `false`면 브라우저의 메뉴를 쓴다. */
  contextMenu?: boolean | ((place: { area: "cell" | "head" | "empty"; key: string | null; column: string | null; defaults: MenuItem[] }) => MenuItem[]);
  /** 기본 `"standard"` */
  interaction?: Interaction;
  /**
   * `"pages"`는 쪽을 넘기고, `"infinite"`는 끝에 가까워지면 이어 불러오고, `"all"`은 전체를 한 목록으로 보며 필요한 구간만 받는다.
   * `"cursor"`는 `"infinite"`처럼 이어 불러오되 앞 구간의 답이 준 커서로 다음 구간을 받는다. `loadPage`에서만 쓰고 `tree`, `group`과는 쓰지 못한다.
   * `"pages"`가 아니면 높이를 정하지 않았을 때 560px이다. 기본 `"pages"`
   */
  paging?: "pages" | "infinite" | "cursor" | "all";
  /** 높이를 정한 표에서 보이는 행만 그린다. `"pages"`에서만 끌 수 있다. 기본 `true` */
  virtualScroll?: boolean;
  /**
   * 행을 고르는 체크박스의 칸. 기본은 `true`다. 고를 일이 없는 표에서 끈다. `renderExpanded`와 함께는 끌 수 없다.
   * 끄면 `rowClick: "select"`가 아닌 한 Space와 우클릭 메뉴로도 고르지 않는다.
   */
  checkboxes?: boolean;
  /** 행과 열의 이동, 나타남과 값 강조. 운영체제에서 움직임을 줄이면 쓰지 않는다. 기본 `"auto"` */
  motion?: "auto" | "none";
  pinnedRows?: PinnedRows;
  summaryRows?: SummaryRow<Row>[];
  pinLimits?: PinLimits;
  formats?: FormatRule[];
  /** `false`면 설정 단추를 없앤다. */
  settings?: Settings | false;
  /** 한 목록으로 보는 방식에서는 한 번에 받는 행 수다. 기본 `30`, 한 목록은 `100` */
  pageSize?: number;
  pageSizes?: number[];
  /** 여러 개를 넣으면 앞이 우선한다. */
  defaultSort?: Sort | Sort[] | null;
  /** 초기화하면 돌아갈 필터와 상세 조건 */
  defaultFilters?: Record<string, string>;
  defaultCondition?: Condition | null;
  filters?: Filter[];
  initialState?: GridState | GridStateV1 | null;
  /** `"instant"`는 입력하는 대로, `"enter"`는 Enter나 버튼으로 찾는다. 브라우저 처리면 기본 `"instant"` */
  searchMode?: "instant" | "enter";
  /** 즉시 검색에서 입력을 멈춘 뒤 기다리는 시간(ms). 기본 `300` */
  searchDelay?: number;
  /** 상세 조건 편집기. 기본 `true` */
  advancedSearch?: boolean;
  /** `false`면 한 열로만 정렬한다. `maxSortKeys: 1`과 같다. 기본 `true` */
  multiSort?: boolean;
  /** 함께 정렬할 수 있는 열의 수. 가득 찬 뒤에 더하면 맨 뒤의 정렬을 바꾼다. 기본 `null`(제한 없음) */
  maxSortKeys?: number | null;
  /** `storage`가 있어야 한다. 기본 `false` */
  recentSearches?: boolean;
  /** 표시 개수, 열 배치, 밀도, 테마, 서식과 최근 검색어를 `localStorage`에 둘 때의 구분. 없으면 저장하지 않는다. */
  storage?: { user: string; menu: string } | null;
  pager?: { position?: "top" | "bottom" | "both"; block?: 5 | 10 };
  /** 행을 누르거나 Enter를 눌렀을 때의 동작. 상세를 연결했으면 기본 `"detail"` */
  rowClick?: "detail" | "newTab" | "select" | "expand" | "none";
  /** 상세 주소. 새 탭 열기와 주소 복사에 쓴다. `http:`, `https:`와 상대 주소만 받는다. */
  detailHref?: Registered<(request: { key: string }) => string>;
  renderExpanded?: Registered<(request: { key: string; row: Row }, context: Context) => Node | string | Promise<Node | string>>;
  /**
   * 행 아래에 펼칠 독립된 표의 옵션을 돌려준다. `renderExpanded`와 함께 쓰지 못한다.
   * 언어, 테마와 행 높이는 적지 않으면 이 표를 따르고 구성은 `"simple"`이다. 접으면 없앤다.
   */
  detailGrid?: Registered<(request: { key: string; row: Row }, context: Context) => GridOptions<any> | Promise<GridOptions<any>>>;
  /** 키와 명령을 잇는다. `null`은 기본 키를 끈다. 예: `{ "Mod+Enter": "openDetail" }` */
  keys?: Record<string, Command | CommandName | null>;
  /** `initial`과 `refresh`의 기본은 둘 다 `"spinner"`다. 색과 스피너를 적지 않으면 `setLoadingStyle`이나 테마를 따른다. */
  loading?: { initial?: LoadingMode; refresh?: LoadingMode } & LoadingStyle;
  states?: Partial<Record<StateName, StateContent>>;
  permissions?: Partial<Permissions>;
  /** 행과 셀마다 동작을 허용할지. 참이 아니거나 던지면 거부다. `row`는 가린 값이 든 사본이다. */
  can?: Registered<(request: { action: "detail" | "copy" | "select" | "reveal" | "edit" | "delete" | (string & {}); key: string | null; column: string | null; row: Row | undefined }) => boolean>;
  reveal?: RevealOptions | null;
  /** 던지거나 늦어도 사용자의 동작은 멈추지 않는다. */
  audit?: Registered<(entry: AuditEntry) => unknown>;
  /** 감사 기록에 행과 열의 키를 담는다. 기본 `false` */
  auditTargets?: boolean;
  /** 저장을 마친 감사 기록에 앞뒤의 값을 담는다. 기본 `false` */
  auditValues?: boolean;
  /** `editable`인 열을 고칠 수 있게 한다. 기본은 끈 것이다. */
  editing?: boolean | EditingOptions<Row>;
  /** 수식의 설정. 열에 `formula`나 `formulas`가 있을 때만 쓴다. */
  formulas?: FormulaOptions<Row> | null | false;
  /** 찾기와 바꾸기. 기본은 끈 것이다. */
  find?: boolean | FindOptions;
  /** 서버 처리 표에서 검색 결과 전체를 찾는다. 없으면 받은 행에서만 찾는다. */
  findCells?: Registered<(request: FindRequest, context: Context) => Promise<FindResult<Row>>>;
  aggregates?: AggregateOptions | null;
  /** 고른 행을 모두 받지 않았을 때의 집계. `keys`가 `null`이면 `excludedKeys`를 뺀 검색 결과 전체다. */
  aggregate?: Registered<(request: { query: Query; keys: string[] | null; excludedKeys: string[] | null; columns: string[]; scope?: "all" }, context: Context) => Promise<Totals>>;
  /** `applyChanges`로 받은 변경의 반영 */
  live?: LiveOptions;
  /** 함께 보는 사람의 표시. 기본은 끈 것이다. */
  presence?: boolean | PresenceOptions | null;
  /** 한 표를 위아래, 좌우나 네 영역으로 나눈다. `true`면 나누지 않은 채로 시작한다. */
  split?: boolean | SplitViewOptions | null;
  /** 좁은 화면에서 행을 카드로 보인다. `true`면 너비가 600px보다 좁을 때 바뀐다. */
  cards?: boolean | CardOptions | null;
  /** 고른 행의 값, 차이와 증감률을 표 아래에서 비교한다. */
  compare?: boolean | CompareOptions<Row> | null;
  /** 상태 표시줄의 항목. 기본 `["selected", "cells", "stats", "changes", "loadedAt", "connection"]` */
  statusItems?: StatusItem[];
  /** 파일 가져오기. 서버 처리 표에는 `check`와 `apply`가 있어야 한다. 기본은 끈 것이다. */
  importing?: boolean | ImportOptions;
  /** 형식과 범위를 고르는 내보내기. 브라우저 처리 표는 서버 없이 파일을 만든다. */
  exporting?: boolean | ExportOptions;
  /** 서버의 백그라운드 작업 목록 */
  jobs?: JobsOptions | null | false;
  /** 브라우저 인쇄. `true`면 기본값이다. */
  printing?: boolean | PrintOptions<Row> | null;
  /** 화면, 인쇄물과 파일에 넣는 워터마크 */
  watermark?: WatermarkOptions | false | null;
  /** 상위 행과 하위 행으로 이어진 자료 */
  tree?: TreeOptions<Row> | null;
  /** 값으로 행을 묶는다. `true`나 기준의 배열도 받는다. */
  group?: boolean | (string | GroupBy)[] | GroupOptions | null;
  /** 자료를 밖으로 내보내는 길마다의 제한. 빠진 길은 허용이다. */
  egress?: EgressOptions;
  /** 조회한 행의 보관. `storage`와 `loadPage`가 있어야 한다. 기본 `"memory"` */
  cache?: "memory" | CacheOptions | null;
  openDetail?: Registered<(request: { key: string; state: GridState }, context: Context) => void | Promise<void>>;
  verifySelection?: Registered<(request: { keys: string[]; query: Query }, context: Context) => Promise<string[]>>;
  prepareExport?: Registered<(request: PrepareRequest, context: Context) => Promise<PrepareResult>>;
  startExport?: Registered<(request: StartRequest, context: Context) => Promise<ExportJob>>;
  getExportStatus?: Registered<(request: { jobId: string }, context: Context) => Promise<ExportJob>>;
  downloadExport?: Registered<(request: { jobId: string }, context: Context) => Promise<{ blob: Blob; fileName: string }>>;
  approveExport?: Registered<
    (request: { confirmationId: string; requires: Requirement[]; kind?: "print"; reason?: string; ticket?: string }, context: Context) => Promise<{ approval: string } | ApprovalPending>
  >;
  /** 작업 상태를 확인하는 간격(ms). 기본 `1000` */
  pollInterval?: number;
  locale?: Locale;
  /** 줄이 시작하는 쪽. 기본 `"auto"`는 언어를 따르고, 그 밖에는 페이지의 방향을 이어받는다. */
  direction?: "auto" | "ltr" | "rtl";
  /** 바꿀 문구만 넣는다. 키는 `messages.js`에 있다. */
  messages?: Record<string, string>;
}

export type GridStatus =
  | "idle"
  | "loading"
  | "ready"
  | "empty"
  | "noMatch"
  | "denied"
  | "failed"
  | "invalidQuery"
  | "needsInput"
  | "invalidKeys";

export interface GridEventMap {
  /** `path`는 틀린 옵션이나 응답, 실패한 표시 함수의 자리다. 찾지 못했으면 없거나 null이다. */
  "omgr-error": CustomEvent<{ code: ErrorCode; requestId: number | string | null; path?: string | null }>;
  "omgr-statechange": CustomEvent<{
    status: GridStatus;
    page: number;
    total: number | null;
    selectedCount: number;
  }>;
}

interface EventBase<Name> {
  name: Name;
  gridId: string;
  /** 동작마다 다른 번호 */
  actionId: number;
  /** `"server"`는 `conflict`에만 있다. */
  source: "user" | "api" | "server";
}

export interface SelectDetail {
  /** 이번에 바꾼 행. 전체 선택이면 없다. */
  keys?: string[];
  all?: boolean;
}

export interface LayoutDetail {
  kind: "move" | "hide" | "width" | "group" | "density" | "theme" | "formats" | "pin" | "split" | "cards" | "reset" | "view";
  /** 바꾼 열이나 묶음 */
  key?: string;
}

export interface ViewDetail {
  kind: "apply" | "save" | "remove" | "default";
  /** 새로 저장하기 전이나 기본 지정을 풀 때는 null이다. */
  id: string | null;
}

/** 이벤트 이름과 담긴 값. 행 값과 검색어는 담지 않는다. */
export interface HandlerMap {
  beforeQuery: { kind: "search" | "filter" | "condition" | "focus" | "sort" | "page" | "pageSize" | "reset" | "refresh" | "view" };
  query: { status: GridStatus; total: number | null; page: number };
  beforeSelect: SelectDetail;
  select: SelectDetail & { count: number; all: boolean };
  beforeDetail: { key: string };
  detail: { key: string };
  beforeBatch: BatchDetail;
  batch: BatchDetail;
  beforeCopy: {};
  copy: { count: number };
  beforeExport: {};
  /** 서버가 정한 건수를 모르면 `count`가 `null`이다. */
  beforePrint: { scope: ExportScope; count: number | null; columns: string[] };
  beforeImport: { mode: ImportMode; added: number; changed: number; removed: number };
  /** 행의 수다. 브라우저 처리 표에는 `rows`에 바뀐 행이 있다. */
  /** 작업의 상태가 바뀌었다. */
  job: { jobId: string; kind: string; status: string; code?: ErrorCode };
  import: {
    mode: ImportMode; added: number; changed: number; removed: number; failed: number;
    rows?: { added: Record<string, unknown>[]; changed: Record<string, unknown>[]; removed: string[] };
  };
  export: { count: number };
  /** 인쇄 창을 열었다. 실제로 찍었는지는 브라우저가 알려 주지 않는다. */
  print: { scope: ExportScope | "compare"; count: number | null; pages: number | null };
  /** 비교를 열고 닫거나 대상, 기준과 보는 방법을 바꿨다. */
  compare: CompareState & { source: "user" | "api" };
  beforeLayout: LayoutDetail;
  layout: LayoutDetail;
  beforeView: ViewDetail;
  view: ViewDetail;
  /** 현재 셀이나 고른 범위가 바뀌었다. `key`와 `column`은 현재 셀이고 아직 고르지 않았으면 `null`이다. */
  cells: { count: number; key: string | null; column: string | null };
  /** 표 안에서 스크롤해 맨 위의 행이 바뀌었다. */
  scroll: { key: string };
  /** `linkGrids`의 `events`로 받은 상대 표의 이벤트 */
  linked: { from: OmgrGridElement; event: GridEvent<keyof HandlerMap> };
  plugin: { kind: "use" | "enable" | "disable" | "remove" | "configure"; id: string; status: PluginStatus | "removed" };
  /** `false`를 돌려주면 보내지 않고 변경을 남긴다. */
  beforeSave: { changes: Change[] };
  /** 행의 키다. */
  save: { saved: string[]; failed: string[]; conflicts: string[]; waiting: string[]; code?: string };
  /** 편집기를 열었다. */
  edit: { key: string; column: string };
  /** `removed`가 참이면 다른 사람이 그 행을 지웠다. */
  conflict: { key: string; columns: string[]; removed: boolean };
  /** 행을 펼치거나 접었다. 모두 펼치거나 접으면 `key`가 `null`이다. */
  expand: { source: "user" | "api"; key: string | null; open: boolean };
  beforeMove: RowMoveDetail;
  move: RowMoveDetail;
  /** 묶는 기준이나 소계의 자리를 바꿨다. */
  group: GroupState & { source: "user" | "api" };
  /** 식을 다시 계산했거나 옮겨 적었다. */
  calculate: CalculateDetail;
  error: { code: ErrorCode; requestId: number | string | null; /** 틀린 옵션이나 응답, 실패한 표시 함수의 자리 */ path?: string | null; /** `PLUGIN_FAILED`일 때 */ plugin?: string };
}

export type GridEvent<Name extends keyof HandlerMap> = EventBase<Name> & HandlerMap[Name];
export type CancellableEvent<Name extends keyof HandlerMap> = GridEvent<Name> & { cancelled: boolean; cancel(): void };

/** `before…`에서 `false`를 돌려주거나 `cancel()`을 부르면 실행하지 않는다. `beforeCopy`는 기다리지 않는다. */
export type Handler<Name extends keyof HandlerMap> = Name extends "beforeCopy"
  ? (event: CancellableEvent<Name>) => boolean | void
  : Name extends `before${string}`
    ? (event: CancellableEvent<Name>) => boolean | void | Promise<boolean | void>
    : (event: GridEvent<Name>) => void;

/** 표에 보이는 순번. 위쪽 고정, 본문, 아래쪽 고정 순서로 센다. 체크박스 열과 요약 행은 세지 않는다. */
export interface Cell {
  row: number;
  column: number;
}

export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** `createGrid`로 만든다. 떼어 낸 동안에는 메서드가 아무 일도 하지 않는다. */
export class OmgrGridElement extends HTMLElement {
  /** 구독하고 해제 함수를 돌려준다. */
  on<Name extends keyof HandlerMap>(name: Name, handler: Handler<Name>): () => void;
  once<Name extends keyof HandlerMap>(name: Name, handler: Handler<Name>): () => void;

  /** 떼어 낸 동안에는 `null` */
  getState(): GridState | null;
  refresh(): void;
  /** `rows`나 `loadRows`로 만든 표의 자료 전체를 바꾼다. */
  setRows(rows: object[]): void;
  setSearch(text: string): void;
  setFilter(key: string, value: string | null): void;
  setCondition(condition: Condition | null): void;
  /** 처음 정한 조건으로 돌아간다. */
  resetQuery(): void;
  /** 이 열만 정렬한다. `{ add: true }`면 다른 열의 정렬을 남긴다. */
  setSort(key: string, direction: SortDirection | null, options?: { add?: boolean }): void;
  setSorts(sorts: Sort[]): void;
  /** 한 목록으로 보는 방식에서는 그 구간의 첫 행으로 간다. */
  setPage(page: number): void;
  setPageSize(pageSize: number): void;
  openConditions(): void;

  /** 지금 쪽에 있는 행을 고르거나 해제한다. */
  toggleRow(key: string): void;
  /** 검색 결과 전체를 고른다. */
  selectAll(): void;
  clearSelection(): void;
  /** 하위 행을 펼친다. 이미 펼쳤거나 펼칠 것이 없거나 받지 못했으면 `false`다. */
  expandRow(key: string): Promise<boolean>;
  /** 펼친 행의 상세 그리드. 없으면 null */
  getDetailGrid(key: string): OmgrGridElement | null;
  collapseRow(key: string): Promise<boolean>;
  /** `depth`단계까지(없으면 모두) 펼친다. `key`를 주면 그 행 아래만이다. */
  expandAll(options?: { depth?: number | null; key?: string | null }): Promise<boolean>;
  collapseAll(): Promise<boolean>;
  /** 계층에서 행을 옮긴다. 확인 창은 띄우지 않는다. 기본은 최상위의 맨 뒤다. 옮기지 못했으면 `false`다. */
  moveRows(keys: string[], to?: { parent?: string | null; place?: "first" | "last" | "before" | "after"; near?: string | null }): Promise<boolean>;
  treeState(): TreeState | null;
  /** 묶는 기준을 통째로 바꾼다. 빈 배열이면 푼다. 바뀌었으면 `true`다. */
  setGroup(by: (string | GroupBy)[], options?: { subtotal?: Subtotal }): boolean;
  getGroup(): GroupState | null;
  openDetail(key: string): void;

  /** 고칠 수 없는 셀이면 `false`다. */
  editCell(key: string, column: string): boolean;
  /** 화면에서 고칠 때와 같은 권한과 검증을 거친다. */
  setCells(cells: ({ key: string; column: string } & ({ value: unknown } | { formula: string }))[]): { accepted: number; refused: { key: string; column: string }[] };
  /** 지금 자리의 주소로 적은 식. 식이 없거나 볼 수 없으면 `null`이다. */
  getFormula(key: string, column: string): string | null;
  /** 읽을 수 없거나 고칠 수 없으면 `false`다. */
  setFormula(key: string, column: string, formula: string): boolean;
  /** 미뤄 둔 식을 모두 계산하고 다시 계산한 셀의 수를 돌려준다. */
  recalculate(): number;
  /** 새 행의 임시 키를 돌려준다. 더할 수 없으면 `null`이다. */
  addRow(values?: Record<string, unknown>, options?: { place?: "first" | "last" }): string | null;
  /** 모두 더할 수 없으면 하나도 더하지 않고 `null`이다. `near`를 주면 그 행의 위나 아래에 둔다. */
  addRows(rows: Record<string, unknown>[], options?: { place?: "first" | "last"; near?: { key: string; side: "above" | "below" } | null }): string[] | null;
  /** 받은 행을 복제해 그 아래에 둔다. */
  duplicateRows(keys: string[]): string[] | null;
  /** 탭과 줄바꿈으로 나눈 글자를 현재 셀부터 넣고 바꾼 셀의 수로 이행한다. 넣을 수 없는 셀이 있으면 사용자에게 묻는다. */
  paste(text: string): Promise<number>;
  /** 고른 범위의 첫 행이나 첫 열을 나머지에 복사한다. */
  fillCells(direction: "down" | "right"): Promise<number>;
  /** 되돌린 것이 있으면 `true`다. */
  undo(): boolean;
  redo(): boolean;
  /** 다음에 되돌리거나 다시 할 작업의 이름 */
  getHistory(): { undo: HistoryName | null; redo: HistoryName | null };
  openFind(options?: { replace?: boolean; text?: string | null }): void;
  closeFind(): void;
  /** 확인 창 없이 지우고 그 수를 돌려준다. */
  deleteRows(keys: string[]): number;
  restoreRows(keys: string[]): number;
  /** 모두 저장했으면 `true`로 이행한다. */
  saveChanges(): Promise<boolean>;
  /** `key`를 주지 않으면 모든 변경을 취소한다. */
  discardChanges(target?: { key?: string | null; column?: string | null }): boolean;
  getChanges(): PendingChange[];
  /** 앱이 서버와의 연결 상태를 알린다. `resumed`는 끊긴 동안의 변경을 이어 받았다는 뜻이다. */
  setConnection(state: "online" | "reconnecting" | "offline", options?: { resumed?: boolean }): void;
  /** 다른 사람이 가진 잠금 전부를 바꾼다. */
  setLocks(locks: Lock[]): void;
  /** 함께 보는 사람을 바꾼다. `count`는 나를 포함한 수다. `null`이면 모두 지운다. */
  setPresence(presence: { count?: number; people?: Person[] } | null): void;
  /** 표를 나누거나 합친다. 적지 않은 것은 그대로 둔다. `split` 옵션이 있어야 한다. */
  setSplit(split: SplitState): void;
  /** 사용자가 고른 것처럼 카드나 표로 바꾼다. `cards` 옵션이 있어야 한다. */
  setCards(mode: CardMode): void;
  getCards(): { mode: CardMode; on: boolean } | null;
  getSplit(): SplitState | null;
  /** 행을 비교한다. 키를 주지 않으면 고른 행이다. `compare` 옵션이 있어야 한다. */
  openCompare(keys?: string[]): void;
  closeCompare(): void;
  setCompare(change: Partial<CompareState>): void;
  getCompare(): CompareResult | null;
  /** 앱이 막았으면 `null`로 이행한다. */
  printCompare(): Promise<{ count: number } | null>;
  exportCompare(format?: "xlsx" | "csv"): Promise<{ count: number } | null>;
  /** 표를 떼었으면 `null`이다. */
  getLive(): LiveStats | null;
  /** 다른 사용자의 변경을 반영한다. 이미 받은 `id`이면 `false`다. */
  applyChanges(changes: RowChange[], options?: { id?: string | null }): boolean;

  toggleExpanded(key: string): void;
  focusCell(row: number, column: number): void;
  getCells(): { current: Cell | null; areas: CellRange[]; count: number; key: string | null; column: string | null } | null;
  getKeys(): { keys: string; command: Command | CommandName }[];
  /** 행이나 셀 하나가 갱신 중임을 표시한다. */
  setLoading(key: string, loading: boolean, columnKey?: string): void;
  openExport(): void;
  /** 범위와 용지를 고르는 인쇄 창을 연다. */
  openPrint(): void;
  /**
   * 창 없이 인쇄한다. 할 수 없으면 까닭이 든 `OmgrError`로 거절하고, `beforePrint`가 막았으면 `null`이다.
   * `excluded`는 인쇄 권한이 없어 뺀 행의 수다. `server`면 `printing.send`에 맡기고 `jobId`를 준다.
   */
  print(options?: PrintChoice & { scope?: ExportScope; columns?: string[]; reason?: string; server?: boolean }): Promise<{ count: number; pages?: number; excluded?: number; jobId?: string } | null>;
  /** 파일을 주지 않으면 고르는 화면부터 연다. */
  openImport(files?: Iterable<File | Blob | object[]>): void;
  /** 작업 목록을 연다. */
  openJobs(): void;
  /** 앱이 작업을 시작했을 때 목록을 다시 받는다. */
  refreshJobs(): Promise<void>;
  /** 순번(0부터)의 행을 맨 위에 둔다. 옮기지 못하면 `false`다. */
  scrollToRow(row: number): boolean;
  /** 받은 행에서만 찾는다. */
  scrollToKey(key: string): boolean;

  /** 고정한 것이 없거나 한도를 넘거나 확인을 기다리면 `false`다. `null`은 해제다. */
  pinColumns(keys: string[], side: Side | null): boolean;
  /** 받은 행만 고정할 수 있다. */
  pinRows(keys: string[], side: "top" | "bottom" | null): boolean;
  /** 앞의 열과 위의 행을 그 수만큼만 고정한다. */
  pinFirst(count: { columns?: number; rows?: number }): boolean;
  /** 현재 셀보다 왼쪽의 열과 위쪽의 행을 고정한다. */
  freezeAtCell(): boolean;
  /** 필수 고정은 남는다. */
  unpinAll(): boolean;
  /** 고정을 풀지 않고 잠시 원래 자리로 돌려보낸다. */
  setPinsCollapsed(collapsed: boolean): boolean;

  /** `before`나 `after`에 이웃 열이나 묶음의 키를 준다. 제한에 걸리거나 확인을 기다리면 `false`다. */
  moveColumn(key: string, place: { before: string } | { after: string }): boolean;
  setColumnHidden(key: string, hidden: boolean): void;
  setColumnWidth(key: string, width: number): void;
  /** 지금 쪽의 내용에 맞춘다. 키를 주지 않으면 보이는 열 모두다. */
  fitColumns(keys?: string[]): void;
  setGroupCollapsed(key: string, collapsed: boolean): void;
  /** 열, 밀도, 테마와 서식을 옵션의 처음 값으로 되돌린다. */
  resetLayout(): void;
  setTheme(theme: Theme): void;
  setDensity(density: Density): void;
  /** 조건, 선택과 쪽은 그대로 두고 언어를 바꾼다. */
  setLocale(locale: Locale, options?: { messages?: Record<string, string> }): void;
  /** 지역 설정 전체를 바꾼다. 조건과 선택은 남는다. */
  setRegion(region: Region | null): void;
  setFormats(rules: FormatRule[]): void;
  getFormats(): FormatRule[];
  /** 실행했으면 `true`다. 확인을 기다리거나 쓸 수 없으면 `false`다. */
  runCommand(name: CommandName, place?: { key?: string; column?: string }): boolean;
  /** 자료, 선택과 보던 자리를 두고 배치만 바꾼다. */
  setLayout(layout: LayoutName | LayoutOptions): void;
  /** 없는 탭이면 `false`다. */
  openPanel(id: string): boolean;
  closePanel(): void;
  getViews(): { views: ViewInfo[]; currentId: string | null; defaultId: string | null };
  /** 적용했으면 `true`로 이행한다. */
  applyView(id: string): Promise<boolean>;
  saveView(input: { name: string; scope?: ViewScope; groups?: string[] }): Promise<ViewInfo | null>;
  resetColumn(key: string): boolean;
  resetColumns(): void;
  /** 열, 조건과 기기에 기억한 개인 설정을 처음으로 돌린다. 저장한 보기는 남는다. */
  resetAll(): void;
  openSettings(): void;

  /** 넣지 않은 항목은 지금 값을 유지한다. */
  setPermissions(permissions: Partial<Permissions>): void;
  /** 서버의 권한이 바뀌었다는 통지를 받았을 때 부른다. 받은 자료를 지우고 보던 조건으로 다시 확인한다. */
  recheckAccess(): Promise<void>;
  /** 하나라도 열었으면 `true`로 이행한다. */
  reveal(cells: { key: string; column: string }[], options?: { reason?: string }): Promise<boolean>;
  /** 열어 둔 원문을 모두 가린다. */
  hideRevealed(): void;
  revokeAccess(): void;
  restoreAccess(): void;
  /** 받은 행의 값. 저장하지 않은 변경을 반영하고 가린 값은 가린 채다. */
  getRow(key: string): Record<string, any> | null;
  /** 상위에서 고른 행의 키. `null`이면 비우고 기다린다. 바뀐 것이 없으면 `false`다. */
  setParent(parent: string[] | { keys: string[] } | null): boolean;

  /** 적은 옵션만 바꾼다. 조건, 선택, 배치와 저장하지 않은 변경은 남는다. 틀린 옵션이면 거부하고 앞선 표를 그대로 둔다. */
  setOptions<Row extends object = Record<string, any>>(patch: OptionsPatch<Row>): Promise<void>;
  /** 켰으면 `true`, 시작하다 실패했으면 `false`다. */
  use<Settings>(plugin: Plugin<Settings>, settings?: Settings): Promise<boolean>;
  disablePlugin(id: string): Promise<boolean>;
  enablePlugin(id: string): Promise<boolean>;
  /** 끄고 등록도 지운다. 옵션에 그 이름이 남아 있으면 끄기만 하고 `false`다. */
  removePlugin(id: string): Promise<boolean>;
  configurePlugin(id: string, settings: unknown): Promise<boolean>;
  getPlugins(): PluginInfo[];

  /** 요청과 상태 확인을 멈추고 화면은 그대로 둔다. */
  pause(): void;
  resume(): void;
  /** 표를 떼고 `on`으로 건 구독을 모두 지운다. */
  destroy(): void;

  addEventListener<K extends keyof GridEventMap>(
    type: K,
    listener: (this: OmgrGridElement, event: GridEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: HTMLElement, event: HTMLElementEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener<K extends keyof GridEventMap>(
    type: K,
    listener: (this: OmgrGridElement, event: GridEventMap[K]) => void,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (this: HTMLElement, event: HTMLElementEventMap[K]) => void,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

/** 표를 만들어 `container` 끝에 붙이고 첫 조회를 시작한다. 옵션이 잘못되면 `OmgrError`로 거부한다. */
/** `signal`은 표를 붙이기 전까지만 본다. 그 전에 끊기면 붙이지 않고 `signal.reason`으로 거절한다. */
export function createGrid<Row extends object = Record<string, any>>(
  container: Element,
  options: GridOptions<Row>,
  context?: { signal?: AbortSignal | null },
): Promise<OmgrGridElement>;

/** `container`는 요소나 CSS 선택자다. 만든 표는 `ready`로 받는다. */
export class OmgrGrid<Row extends object = Record<string, any>> {
  constructor(options: GridOptions<Row> & { container: Element | string });
  readonly ready: Promise<OmgrGridElement>;
  /** `version: 1`인 JSON 설정으로 만든다. `overrides`가 우선한다. */
  static fromConfig(
    url: string | URL,
    overrides: Partial<GridOptions> & { container: Element | string },
  ): Promise<OmgrGridElement>;
}

/** 서버와 같은 규칙으로 값을 가린다. 이미 가린 값은 바뀌지 않는다. */
export function mask<Value extends string | number | null | undefined>(rule: MaskRule, value: Value): Promise<Value extends null | undefined ? Value : string>;

/** 피벗의 네 영역 */
export type PivotArea = "rows" | "columns" | "values" | "filters";

export type PivotField<Row extends object = any> = Column<Row> & {
  /** `false`면 피벗에 쓰지 않는다. `areas`는 놓을 수 있는 영역, `kinds`는 고를 수 있는 집계다. */
  pivot?: false | { areas?: PivotArea[]; kinds?: GroupKind[] } | null;
};

export interface PivotValue {
  /** 집계할 필드. 적지 않으면 원본의 건수다. 계산 필드는 `calc:<id>`다. */
  key?: string | null;
  kind?: GroupKind | "rows" | "after";
  format?: ValueFormat | null;
}

export interface PivotFilter {
  key: string;
  /** 볼 값. `null`은 빈 값이다. 적지 않으면 모두 본다. */
  values?: (string | null)[] | null;
  /** 숫자와 날짜 필드의 범위. 양 끝을 포함한다. */
  from?: number | string | null;
  to?: number | string | null;
}

export interface PivotCalculation {
  id?: string;
  title: string;
  /** `after`는 `[열:집계]`, `row`는 `[열]`로 적은 사칙연산. 예: `[amount:sum] / [quantity:sum]` */
  expr: string;
  /** `row`는 원본 한 행마다 계산한 뒤 집계하고, `after`는 집계한 값으로 계산한다. 기본은 `after`다. */
  mode?: "row" | "after";
  format?: ValueFormat | null;
}

export interface PivotLayout {
  rows?: (string | GroupBy)[];
  columns?: (string | GroupBy)[];
  values?: (string | PivotValue)[];
  filters?: PivotFilter[];
  calculated?: PivotCalculation[];
  /** 합계 행과 합계 열. 기본은 둘 다 보인다. */
  totals?: boolean | { rows?: boolean; columns?: boolean };
}

/** `getState`로 받아 저장하고 `setState`나 `initialState`로 되돌린다. 결과의 값은 없다. */
export interface PivotState extends PivotLayout {
  version: 1;
  /** 접은 묶음 */
  open?: TreeState | null;
  /** 결과의 정렬 */
  sort?: Sort[];
}

/** 서버에 보내는 계산 방법. `omgr-query`의 `PivotPlan`으로 그대로 읽는다. */
export interface PivotRequest {
  query: Query;
  plan: {
    rows: unknown[];
    columns: unknown[];
    values: { key?: string; kind: string }[];
    calculated: { key: string; expr: string }[];
    after: string[];
    calendar: unknown;
    limits: { rows: number; columns: number };
  };
}

/** 피벗의 한 자리. 합계는 짧은 경로고 전체는 빈 배열이다. */
export interface PivotSpot {
  row: (string | null)[];
  column: (string | null)[];
}

export interface PivotHeading {
  path: (string | null)[];
  leaf: boolean;
}

export interface PivotResult {
  rows: PivotHeading[];
  columns: PivotHeading[];
  /** `[행][열][값]`. 원본이 없는 자리는 빈 배열이다. */
  cells: (number | string | null)[][][];
  /** 조건에 맞는 원본의 건수 */
  total: number;
  exceeded?: boolean | unknown;
  /** 지금 사용자가 볼 수 있는 필드. 빠진 필드는 구성에서 뺀다. */
  fields?: string[];
  /** `false`면 집계만 볼 수 있다. */
  detail?: boolean;
}

export interface PivotDetailRequest extends PivotRequest {
  spot: PivotSpot;
  sort: Sort[];
  page: number;
  pageSize: number;
  /** 원본의 표에서 더 좁힌 조건. `detail.grid.permissions`로 검색이나 조건을 열었을 때만 값이 있다. */
  within: Pick<Query, "search" | "filters" | "condition">;
}

export interface PivotSpotInfo {
  row: { key: string; unit: string | null; value: string | null; text: string }[];
  column: { key: string; unit: string | null; value: string | null; text: string }[];
  value: { key: string | null; kind: string; title: string; text: string };
  spot: PivotSpot;
  state: PivotState;
}

export interface PivotDetailOptions {
  /** 창, 별도 화면, 같은 자리, 아래의 표, 이벤트만. 기본은 창이다. */
  open?: "modal" | "page" | "replace" | "below" | "event";
  /** `page`에서 열 주소. 그 화면에서 `createPivotDetail`을 부른다. */
  href?: (info: PivotSpotInfo) => string;
  /** 원본의 표에 더할 옵션 */
  grid?: Partial<GridOptions>;
}

export interface PivotOptions<Row extends object = Record<string, any>>
  extends Pick<CommonOptions<Row>, "theme" | "density" | "locale" | "messages" | "region" | "components" | "icons" | "motion" | "audit" | "storage" | "exporting" | "printing" | "watermark" | "label"> {
  fields: PivotField<Row>[];
  rowKey?: string;
  /** 셋 가운데 하나만 준다. `loadPivot`이면 서버가 계산한다. */
  rows?: Row[];
  loadRows?: (context: LoadContext) => Promise<Row[]>;
  loadPivot?: (request: PivotRequest, context: LoadContext) => Promise<PivotResult>;
  /** 서버가 계산할 때 한 자리의 원본 한 쪽. 권한은 서버가 다시 확인한다. */
  loadDetail?: (request: PivotDetailRequest, context: LoadContext) => Promise<PageResult<Row>>;
  /** 처음 구성. «처음 구성으로»가 되돌리는 모습이다. */
  pivot?: PivotLayout;
  initialState?: PivotState | null;
  /** 구성 패널. `open`이면 펴 둔다. `false`면 도구 모음에서 뺀다. */
  panel?: boolean | "open";
  detail?: PivotDetailOptions["open"] | PivotDetailOptions | null | false;
  views?: ViewOptions;
  permissions?: { detail?: boolean; copy?: boolean; export?: boolean; print?: boolean; share?: boolean };
  height?: GridOptions["height"];
  weekStart?: number;
  fiscalStart?: string;
  limits?: { rows?: number; columns?: number };
}

export interface PivotEvents {
  change: { source: "user" | "api"; state: PivotState };
  detail: PivotSpotInfo & { source: "user" };
  view: { source: "user" | "api"; kind: "save" | "apply"; id: string };
  error: { code: string; requestId: string | null };
}

export class OmgrPivotElement extends HTMLElement {
  getState(): PivotState;
  setState(state: PivotState): Promise<void>;
  /** 적은 영역만 바꾼다. */
  setPivot(layout: PivotLayout): Promise<void>;
  swap(): Promise<void>;
  reset(): Promise<void>;
  refresh(): Promise<void>;
  setRows(rows: object[]): Promise<void>;
  togglePanel(open?: boolean): void;
  setLocale(locale: string): void;
  setTheme(theme: string): void;
  on<Name extends keyof PivotEvents>(name: Name, handler: (event: PivotEvents[Name]) => void): () => void;
  destroy(): void;
}

export function createPivot<Row extends object = Record<string, any>>(container: Element, options: PivotOptions<Row>): Promise<OmgrPivotElement>;

/** 피벗의 한 자리에 든 원본만 표로 만든다. `detail.open`이 `page`일 때 열린 화면에서 부른다. */
export function createPivotDetail<Row extends object = Record<string, any>>(
  container: Element,
  options: PivotOptions<Row>,
  asked: { state: PivotState; spot: PivotSpot },
): Promise<OmgrGridElement>;

export type PluginErrorCode =
  | "PLUGIN_DUPLICATE" | "PLUGIN_VERSION" | "PLUGIN_MISSING" | "PLUGIN_CONFLICT" | "PLUGIN_CYCLE" | "PLUGIN_FAILED" | "PLUGIN_IN_USE" | "PLUGIN_CLOSED";
export type PluginStatus = "active" | "disabled" | "failed";

export interface PluginInfo {
  id: string;
  version: string;
  status: PluginStatus;
  /** 이 플러그인에 기대어 켜진 플러그인 */
  requiredBy: string[];
  /** 이 플러그인을 쓰는 옵션의 위치. 예: `columns[2].cell.kind` */
  uses: string[];
}

export interface PluginContext<Settings = any> {
  grid: OmgrGridElement;
  settings: Settings;
  /** 끄거나 표를 없앨 때 끊긴다. */
  signal: AbortSignal;
  /** 끌 때 저절로 풀리는 구독 */
  on<Name extends keyof HandlerMap>(name: Name, handler: Handler<Name>): () => void;
}

/** 플러그인이 더하는 것. 이름 앞에 `플러그인 id/`가 붙는다. */
export interface PluginParts {
  cells?: Record<string, Omit<CustomCell<any, any>, "kind">>;
  editors?: Record<string, {
    open(request: { value: any; row: any; column: string; text: string | null; element: HTMLElement; options: Record<string, any>; commit: () => void; cancel: () => void }): { value(): unknown; focus?(): void; close?(): void };
    parse?(value: any): unknown;
  }>;
  /** 함수를 받는 자리에 이름으로 쓴다. */
  functions?: Record<string, (...args: any[]) => unknown>;
  filters?: Record<string, Omit<Filter, "key">>;
  commands?: Record<string, CustomCommand>;
  /** 자기 명령의 이름. 표의 항목 뒤에 붙는다. */
  toolbar?: string[];
  menu?: string[];
  themes?: Record<string, ThemeDefinition>;
  /** 파일 형식. 내보내기 창과 가져오기 창에 함께 보인다. */
  files?: Record<string, PluginFile>;
  dispose?(): void;
}

export interface PluginFile {
  /** 적지 않으면 형식의 이름이다. */
  label?: Label;
  /** 점을 뺀 소문자 확장자 */
  extension: string;
  type?: string;
  /** 브라우저 처리 표에서 파일을 만든다. 가린 값은 `null`이다. */
  write?(table: { title: string; columns: { key: string; title: string; type: ColumnType }[]; rows: unknown[][]; header: boolean; signal: AbortSignal }): string | Uint8Array | ArrayBuffer | Blob | Promise<string | Uint8Array | ArrayBuffer | Blob>;
  /** 파일에서 표를 읽는다. 그다음의 열 연결과 검증은 기본 형식과 같다. */
  read?(file: Blob, context: { signal: AbortSignal }): { headers: string[]; rows: unknown[][] } | Promise<{ headers: string[]; rows: unknown[][] }>;
}

export interface Plugin<Settings = any> {
  id: string;
  version: string;
  /** 쓸 수 있는 omgr의 버전. 예: `^0.12.0` */
  omgr?: string;
  /** 함께 있어야 하는 플러그인과 버전 */
  requires?: Record<string, string>;
  conflicts?: string[];
  setup(context: PluginContext<Settings>): PluginParts | void | Promise<PluginParts | void>;
}

export type PluginEntry = Plugin<any> | [Plugin<any>, unknown?] | { plugin: Plugin<any>; settings?: unknown; enabled?: boolean };

export function definePlugin<Settings = any>(plugin: Plugin<Settings>): Readonly<Plugin<Settings>>;

export interface LinkOptions {
  /** 상위 표의 현재 행(`true`)이나 체크한 행(`"select"`)의 내역을 하위 표에 보인다. */
  detail?: boolean | "select";
  select?: boolean;
  search?: boolean;
  scroll?: boolean;
  /** 객체면 `{ 이쪽 열: 상대 열 }`이다. */
  widths?: boolean | Record<string, string>;
  /** 상대 표의 `linked` 이벤트로 알릴 이벤트. `before…`는 쓸 수 없다. */
  events?: Exclude<keyof HandlerMap, `before${string}` | "linked">[];
  /** 양쪽으로 맞춘다. `detail`은 언제나 한쪽이다. */
  both?: boolean;
  /** 이쪽의 행 키를 상대의 행 키로 바꾼다. */
  key?: ((key: string) => string) | null;
  /** 상대의 행 키를 이쪽의 행 키로 바꾼다. `key`와 `both`를 함께 쓰면 있어야 한다. */
  keyBack?: ((key: string) => string) | null;
}

export interface PrintedGrid {
  grid: OmgrGridElement;
  /** 새 쪽에서 시작한다. 아니면 앞의 표에 이어 놓는다. */
  newPage?: boolean;
  title?: string;
  scope?: ExportScope;
  columns?: string[];
  reason?: string;
}
/** 여러 표를 한 문서로 인쇄한다. 용지와 머리글은 첫 표의 `printing`을 따른다. 앱이 막거나 그만뒀으면 `null`이다. */
export function printGrids(grids: (OmgrGridElement | PrintedGrid)[], options?: PrintChoice & { title?: string; signal?: AbortSignal }): Promise<{ count: number; pages: number; excluded: number } | null>;
export function linkGrids(from: OmgrGridElement, to: OmgrGridElement, options?: LinkOptions): { unlink(): void };

export interface TransferResult {
  /** `"partial"`이면 옮기지 못했거나 양쪽에 남은 행이 있다. */
  status: "done" | "partial" | "failed";
  done: { from: string; to: string }[];
  /** 옮기지 못해 원본에만 있는 행 */
  failed: { key: string; code: ErrorCode }[];
  /** 대상에 저장했지만 원본에도 남은 행과 저장됐는지 아직 모르는 행 */
  left: { key: string; code: ErrorCode }[];
  /** `left`만 이어서 한다. 대상에 다시 더하지 않는다. */
  retry(): Promise<TransferResult>;
}

/** 받은 행을 다른 표에 더하고 저장한다. `move`면 저장을 확인한 뒤 원본에서 지운다. */
export function transferRows(
  from: OmgrGridElement, to: OmgrGridElement, keys: string[],
  options?: { move?: boolean; map?: ((row: Record<string, any>) => Record<string, any>) | null },
): Promise<TransferResult>;

/** HTML과 JSON 설정에서 이름으로 부를 함수를 등록한다. */
export function register(name: string, run: (...args: any[]) => unknown): void;

/** 테마를 등록한다. 같은 이름을 다시 등록하면 그 테마를 쓰는 표에 바로 반영한다. */
export function registerTheme(name: string, definition: ThemeDefinition): void;
/** `{ name, extends, mode, variables }` 형식의 JSON을 등록하고 이름을 돌려준다. */
export function loadTheme(url: string | URL): Promise<string>;
export function registerLocale(locale: string, definition: LocaleDefinition): void;

/** `loadRows`에 넣을 함수. 배열이나 `{ rows: [...] }` 형식의 JSON을 읽는다. */
export function fromJson<Row extends object = Record<string, any>>(
  url: string,
  options?: { headers?: Record<string, string> },
): (context: Context) => Promise<Row[]>;

/** `loadPage`에 넣을 함수. 조회 요청을 JSON으로 POST한다. */
export function fromRest<Row extends object = Record<string, any>, Result = PageResult<Row>>(
  url: string,
  options?: { headers?: Record<string, string> },
): (request: PageRequest, context: Context) => Promise<Result>;

/** `loadPage`에 넣을 함수. 조회 요청을 변수 `request`로 보내고 답의 첫 필드를 읽는다. */
export function fromGraphql<Row extends object = Record<string, any>, Result = PageResult<Row>>(
  url: string,
  options: {
    query: string;
    headers?: Record<string, string>;
    /** 요청을 스키마의 변수로 바꾼다. */
    variables?: (request: PageRequest) => Record<string, unknown>;
    /** 답의 `data`에서 쪽을 꺼낸다. */
    read?: (data: any) => Result;
  },
): (request: PageRequest, context: Context) => Promise<Result>;

/** `loadRows`에 넣을 함수. 앱이 만든 IndexedDB를 읽는다. 없으면 `SOURCE_NOT_FOUND`다. */
export function fromIndexedDb<Row extends object = Record<string, any>>(options: {
  database: string;
  store: string;
  index?: string | null;
  range?: IDBKeyRange | IDBValidKey | null;
  limit?: number;
}): (context: Context) => Promise<Row[]>;

/** WebAssembly 메모리에 이어 적은 열. 주소는 바이트이고 `valid`는 값이 있는 행의 비트(낮은 자리부터)다. */
export type MemoryColumn =
  | { kind: "text"; /** 행 수보다 하나 많은 `u32` 자리 */ offsets: number; /** UTF-8 */ data: number; valid?: number | null }
  | { kind: "bool" | "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "i64" | "u64" | "f32" | "f64"; data: number; valid?: number | null };

/** `loadRows`에 넣을 함수. `table`은 부를 때마다 지금 주소를 준다. 값은 옮겨 오므로 부른 뒤에 풀어도 된다. */
export function fromMemory<Row extends object = Record<string, any>>(
  table: (context: Context) => MemoryTable | Promise<MemoryTable>,
): (context: Context) => Promise<Row[]>;
export interface MemoryTable {
  memory: WebAssembly.Memory;
  count: number;
  columns: Record<string, MemoryColumn>;
}

/** 서버가 밀어 주는 메시지. 하나도 적지 않은 것은 읽을 수 없는 메시지로 본다. */
export interface StreamMessage {
  id?: string | null;
  /** 이 메시지까지의 처리 위치 */
  position?: string | number | null;
  /** 바로 앞 메시지의 처리 위치. 마지막으로 받은 위치와 다르면 표를 다시 조회한다. */
  after?: string | number | null;
  changes?: RowChange[];
  /** 이어 줄 수 없으니 다시 조회하라. */
  reset?: boolean;
  /** 권한이 바뀌었으니 다시 확인하라. */
  access?: boolean;
  /** 지금 다른 사람이 가진 잠금 전부 */
  locks?: Lock[];
  presence?: { count?: number; people?: Person[] };
}
export interface FollowOptions {
  /** 받은 JSON을 규약의 모양으로 바꾼다. 쓰지 않을 메시지는 `null`을 돌려준다. */
  read?: (message: any) => StreamMessage | null | undefined;
  /** 읽을 수 없는 메시지를 받았을 때 */
  onError?: (error: unknown) => void;
  /** 끊긴 뒤 이을 때 주소에 `from=<처리 위치>`를 붙인다. 함수는 이을 주소를 돌려준다. 기본 `false` */
  resume?: boolean | ((url: string, position: string | number) => string);
  /** 기본 `{ first: 1000, longest: 30000, factor: 2, spread: 0.2 }` */
  retry?: { first?: number; longest?: number; factor?: number; spread?: number };
  /** 이 시간(ms) 동안 아무것도 오지 않으면 끊긴 것으로 본다. 기본은 보지 않는다. */
  silence?: number | null;
}
/** 부르면 그만둔다. */
export interface LiveLink {
  (): void;
  readonly state: "connecting" | "online" | "waiting" | "stopped";
  readonly position: string | number | null;
  /** 이어지지 않고 거듭 시도한 횟수 */
  readonly attempts: number;
  /** 기다리지 않고 다시 잇는다. */
  reconnect(): void;
  /** WebSocket으로 보낸다. 이어지지 않았거나 보낼 수 없는 연결이면 `false`다. */
  send(data: unknown): boolean;
}
/** WebSocket으로 받은 변경을 반영한다. 한 표에는 연결 하나만 두며 새로 이으면 앞의 것을 그만둔다. */
export function followSocket(grid: OmgrGridElement, url: string, options?: FollowOptions & { protocols?: string | string[] }): LiveLink;
/** SSE로 받은 변경을 반영한다. */
export function followEvents(grid: OmgrGridElement, url: string, options?: FollowOptions & { event?: string; withCredentials?: boolean }): LiveLink;
/** 앱이 만든 연결로 받은 변경을 반영한다. `open`은 닫는 함수를 돌려준다. */
export function followStream(
  grid: OmgrGridElement,
  open: (link: { position: string | number | null; ready: () => void; message: (data: unknown) => void; lost: () => void }) => (() => void) | void,
  options?: Omit<FollowOptions, "resume"> & { resume?: boolean },
): LiveLink;

declare global {
  interface HTMLElementTagNameMap {
    "omgr-grid": OmgrGridElement;
  }
}
