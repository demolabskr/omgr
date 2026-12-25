import type { ErrorCode, GridOptions, GridStatus, HandlerMap, OmgrGridElement, Permissions, PluginStatus, SortDirection } from "./index.js";

export interface DevtoolsOptions {
  /**
   * `"production"`이면 호출, 이벤트와 시간을 모으지 않는다. `resume()`을 불러야 모으기 시작한다.
   * 없으면 주소로 정한다. `localhost`, `*.localhost`, `*.test`, `127.*`와 파일로 연 페이지는 `"development"`다.
   */
  mode?: "development" | "production";
  /** 화면을 보일지. 요소를 주면 화면 아래 대신 그 안에 넣는다. 기본은 개발 모드에서 `true`다. */
  panel?: boolean | Element;
  /** 남길 기록의 수. 렌더링은 따로 센다. 기본 `500`, 가장 많게는 `10000` */
  limit?: number;
  /** 개발 도구의 언어. 기본은 첫 표의 언어이고 한국어가 아니면 영어다. */
  locale?: DevtoolsLocale | null;
}

export type DevtoolsLocale = "ko" | "en";

/** 인수의 종류와 개수. 표를 만든 개발자가 정한 이름만 `name`과 `names`에 있다. */
export interface ArgumentSummary {
  type: "text" | "list" | "object" | "number" | "flag" | "function" | "null" | "none" | "options" | "word" | "column" | "columns" | "command" | "panel" | "plugin" | "event" | "theme" | "locale";
  /** 글자 수, 목록의 길이나 객체의 항목 수 */
  count?: number;
  name?: string;
  names?: string[];
}

interface EntryBase {
  /** 남긴 순서 */
  seq: number;
  /** 붙인 때부터의 시간(ms) */
  at: number;
  /** 표의 식별자. 이벤트의 `gridId`와 같다. */
  grid: string;
  /** 걸린 시간(ms). 끝나지 않았으면 `null`이다. */
  ms: number | null;
  code?: ErrorCode;
  /** 옵션의 위치. 모르는 이름은 `…`이다. */
  path?: string;
  /** 잇달아 되풀이해 한 줄로 합친 횟수 */
  times?: number;
}

export interface CallEntry extends EntryBase {
  kind: "call";
  /** 표의 메서드 이름 */
  name: string;
  args: ArgumentSummary[];
  outcome: "running" | "done" | "failed";
  /** 돌려준 참거짓이나 건수 */
  result?: boolean | number;
}

export interface EventEntry extends EntryBase {
  kind: "event";
  name: keyof HandlerMap;
  /** 낱말, 건수와 열 이름 */
  detail: Record<string, string | number | boolean>;
  handlers: number;
  /** `before…`는 허용했는지, 막았는지나 새 동작에 밀렸는지 */
  outcome: "running" | "sent" | "allowed" | "blocked" | "replaced" | "failed";
  /** 처리기의 약속을 기다렸다. */
  waited?: boolean;
}

export interface QueryEntry extends EntryBase {
  kind: "query";
  name: "rows" | "loadRows" | "loadPage";
  detail: { page?: number; pageSize?: number };
  outcome: "running" | "done" | "failed" | "aborted";
  rows?: number | null;
  total?: number | null;
}

export interface DrawEntry extends EntryBase {
  kind: "draw";
  name: "full" | "scroll";
  outcome: "done";
  /** 그려 둔 행의 수 */
  rows: number;
}

export type DevtoolsEntry = CallEntry | EventEntry | QueryEntry | DrawEntry;

/** 이름과 건수로 요약한 상태. 떼어 둔 표에는 `status`부터의 항목이 없다. */
export interface DevtoolsSnapshot {
  grid: string;
  version: string;
  attached: boolean;
  /** 등록한 플러그인의 수 */
  plugins: number;
  source?: "rows" | "loadRows" | "loadPage";
  paging?: "pages" | "infinite" | "cursor" | "all";
  features?: string[];
  look?: { locale: string; theme: string; density: string | number; layout: string };
  status?: GridStatus;
  error?: ErrorCode | null;
  connection?: "online" | "reconnecting" | "offline";
  page?: number;
  pageSize?: number;
  total?: number | null;
  matched?: number | null;
  selected?: number;
  selectedAll?: boolean;
  /** 검색어가 있는지 */
  search?: boolean;
  filters?: number;
  /** 상세 조건에 든 규칙의 수 */
  conditions?: number;
  sort?: { column: string; direction: SortDirection }[];
  columns?: { visible: number; hidden: number; pinned: number };
  /** `kept`는 브라우저 처리 표가 가진 모든 행이고 서버 처리 표에서는 `null`이다. */
  rows?: { received: number; kept: number | null; drawn: number; virtual: boolean };
  /** 편집을 켜지 않았으면 `null` */
  unsaved?: number | null;
  permissions?: Partial<Permissions>;
}

export interface DevtoolsPlugin {
  id: string;
  version: string;
  status: PluginStatus;
  requiredBy: string[];
  uses: (string | null)[];
  /** 켜다 실패한 까닭 */
  code: ErrorCode | null;
  path: string | null;
}

export interface DevtoolsWarning {
  code: string;
  level: "error" | "warning";
  path?: string | null;
  [detail: string]: unknown;
}

export interface TimeSummary {
  count: number;
  last: number;
  median: number;
  /** 95% */
  high: number;
  most: number;
  rows: number | null;
}

/** 문제 신고에 붙일 자료. 셀 값, 검색어, 조건의 값과 행 키는 들어 있지 않다. */
export interface DevtoolsReport {
  format: "omgr-devtools/1";
  version: string;
  mode: "development" | "production";
  recording: boolean;
  madeAt: string;
  browser: string;
  /** 바이트. 잴 수 없거나 재지 않았으면 `null`이다. */
  memory: { page: number | null; core: number | null };
  grids: (Omit<DevtoolsSnapshot, "plugins"> & { plugins: DevtoolsPlugin[]; warnings: DevtoolsWarning[] })[];
  errors: { code: ErrorCode; path: string | null; grid: string; kind: string; name: string; text: Record<DevtoolsLocale, string> }[];
  speed: { query: TimeSummary | null; full: TimeSummary | null; scroll: TimeSummary | null };
  log: DevtoolsEntry[];
}

export interface Devtools {
  readonly mode: "development" | "production";
  readonly grids: OmgrGridElement[];
  readonly recording: boolean;
  /** 나중에 만든 표를 더한다. */
  add(grid: OmgrGridElement): void;
  /** 표 하나만 놓는다. 앞선 기록은 남는다. */
  remove(grid: OmgrGridElement): void;
  /** 기록의 사본. 시간순이다. */
  log(): DevtoolsEntry[];
  snapshot(grid: OmgrGridElement): DevtoolsSnapshot;
  plugins(grid: OmgrGridElement): DevtoolsPlugin[];
  warnings(grid: OmgrGridElement): DevtoolsWarning[];
  measureMemory(): Promise<{ page: number | null; core: number | null }>;
  /** `save`면 JSON 파일로도 내려받는다. */
  export(options?: { save?: boolean }): DevtoolsReport;
  clear(): void;
  /** 표에 건 것을 모두 떼고 모으기를 멈춘다. */
  pause(): void;
  resume(): void;
  show(): void;
  hide(): void;
  /** 건 것, 화면과 기록을 모두 없앤다. */
  detach(): void;
}

/** 표에 붙인다. 붙이기 전의 일은 기록에 없다. 이미 다른 개발 도구가 붙은 표면 넘겨받는다. */
export function attachDevtools(grids: OmgrGridElement | OmgrGridElement[], options?: DevtoolsOptions): Devtools;

export interface OptionFinding {
  /** 언어와 무관하다. */
  code: string;
  level: "error" | "warning";
  path: string | null;
  text: string;
  /** 고치는 방법. 없으면 빈 글자다. */
  hint: string;
}

/** 표를 만들지 않고 옵션을 확인한다. 고칠 것이 없으면 빈 배열이다. 플러그인이 있으면 값은 보지 않고 이름과 플러그인의 관계만 본다. */
export function checkOptions(options: Partial<GridOptions<any>> | Record<string, unknown>, settings?: { locale?: string }): OptionFinding[];

/** 던져진 오류나 오류 코드를 개발자에게 설명한다. 한국어가 아니면 영어다. */
export function explainError(error: unknown, locale?: string): { code: string; path: string | null; text: string };
