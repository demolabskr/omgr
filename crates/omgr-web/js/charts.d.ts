import type { ErrorCode, GridState, GroupBy, GroupKind, OmgrGridElement, OmgrPivotElement, PivotRequest, PivotResult, ValueFormat } from "./index.js";

export type ChartType = "column" | "bar" | "line" | "area" | "combo" | "scatter" | "heatmap" | "pie" | "donut";
/** 표에서 떼어 크게 보는 방식 */
export type ChartStage = "dialog" | "full" | "window";
export type ChartPlace = "top" | "bottom" | "left" | "right";

/** 앱이 설치한 ECharts 6 이상. `import * as echarts from "echarts"`나 `echarts/core`를 넘긴다. */
export interface ChartEngine {
  init(element: any, theme?: any, options?: any): any;
}

export interface ChartValue {
  /** 집계할 열. 적지 않으면 행 수다. */
  key?: string | null;
  /** 기본은 숫자 열이면 `"sum"`, 아니면 `"count"`다. */
  kind?: GroupKind | "rows";
  format?: ValueFormat | null;
  /** `type: "combo"`에서 그릴 모양. 첫 값은 막대, 나머지는 선이다. */
  shape?: "bar" | "line";
  /** `type: "combo"`에서 붙일 축. 기본 `"left"` */
  axis?: "left" | "right";
}

/** 비운 쪽은 자료에 맞춘다. `min`은 `max`보다 작아야 한다. */
export interface ChartRange {
  min?: number | null;
  max?: number | null;
}

export interface ChartLine {
  value: number;
  text?: string | null;
  /** 목표선이면 굵은 점선으로 그린다. */
  goal?: boolean;
  /** 두 축을 쓸 때 어느 축의 값인지 */
  axis?: "left" | "right";
}

/** 저장할 수 있는 구성. 자료의 값은 `colors`의 이름에만 있다. */
export interface ChartState {
  type?: ChartType;
  /** 적지 않으면 축과 값으로 만든다. */
  title?: string | null;
  subtitle?: string | null;
  /** 적지 않으면 표에서 어울리는 열을 고른다. 피벗에서는 쓰지 않는다. */
  x?: string | GroupBy | null;
  /** 계열로 나눌 열. 값이 하나일 때만 쓸 수 있다. */
  series?: string | GroupBy | null;
  /** 넷까지. 적지 않으면 행 수다. */
  values?: (string | ChartValue)[];
  /** 검색 결과 전체, 표의 묶음, 고른 행이나 고른 셀 범위. 기본 `"result"` */
  data?: "result" | "group" | "selected" | "cells";
  /** `data: "cells"`일 때의 범위. `getState`에는 들지 않는다. */
  cells?: { keys: string[]; columns: string[] } | null;
  legend?: "auto" | "top" | "bottom" | "left" | "right" | "none";
  order?: "name" | "desc" | "asc";
  /** `null`이면 항목이 적을 때만 값을 적는다. */
  labels?: boolean | null;
  numbers?: "column" | "plain" | "compact";
  dates?: "long" | "short";
  /** `"basic"`은 테마의 여러 색, `"tone"`은 한 색의 짙기다. 색을 여덟까지 줄 수도 있다. */
  palette?: "basic" | "tone" | `#${string}`[];
  /** 계열이나 조각의 이름마다 정한 색 */
  colors?: Record<string, `#${string}`>;
  /** 피벗에서 그릴 값의 순번 */
  measure?: number;
  /** 막대와 영역을 쌓는 법. 더할 수 없는 값이면 나란히 그린다. */
  stack?: "none" | "stack" | "full";
  /** 선을 곡선으로 잇는다. */
  smooth?: boolean;
  /** 추세선. 쌓은 차트에는 그리지 않는다. */
  trend?: boolean;
  /** 값 축의 범위. 100%로 쌓은 차트에는 쓰지 않는다. */
  range?: ChartRange | null;
  /** 두 축이면 오른쪽 축, 산점도면 가로축의 범위 */
  rangeSecond?: ChartRange | null;
  /** 기준선과 목표선. 넷까지 */
  lines?: ChartLine[];
  tooltip?: "all" | "item" | "none";
  /** 사용자가 움직임을 줄이라고 했으면 `true`여도 움직이지 않는다. */
  motion?: boolean;
  /** 같은 줄의 옆 차트와 나누는 몫. 0.2~5, 기본 1 */
  share?: number;
  open?: boolean;
  /** 표의 둘레에서는 차트의 높이나 너비, 앱이 정한 요소에서는 높이(px) */
  size?: number | null;
  /** 앱이 정한 요소에 있으면 `null`이다. */
  place?: ChartPlace | null;
}

export interface ChartRequest extends PivotRequest {
  /** 고른 행만 셀 때 있다. `all`이면 조건에 맞는 전체에서 `keys`를 뺀 것이다. */
  selection?: GridState["selection"];
}

export interface ChartOptions extends Omit<ChartState, "place"> {
  engine: ChartEngine;
  /** 보기에서 차트를 찾는 이름. 표 하나에 여럿을 붙일 때 정해 두면 순서를 바꿔도 이어진다. */
  id?: string;
  /** 표의 둘레나 차트를 넣을 요소. 기본 `"top"` */
  place?: ChartPlace | Element;
  /** 서버가 처리하는 표에서 집계를 묻는다. 피벗의 `loadPivot`과 같은 답을 받는다. */
  load?: (request: ChartRequest, context: { signal: AbortSignal }) => Promise<PivotResult>;
  /** 표와 차트를 함께 새로 받는 주기(ms). 1000 이상이다. 숨긴 탭에서는 쉰다. */
  refresh?: number | null;
  /** 사용자가 구성을 바꿀 수 있다. 기본 `true` */
  panel?: boolean;
  /** 이보다 항목이 많으면 그리지 않고 알린다. 기본 200, 가장 많게는 2000 */
  limits?: {
    items?: number;
    /** 사용자가 복제해서 만들 수 있는 전체 수. 기본 4, 가장 많게는 8. 1이면 더할 수 없다. */
    charts?: number;
  };
  /** 차트의 문구를 바꾼다. */
  messages?: Record<string, string>;
}

/** 차트의 한 항목. 값은 핵심 로직의 묶음 이름이고 빈 값은 `null`이다. */
export interface ChartItem {
  x: string | null;
  series?: string | null;
}

export interface ChartEvents {
  select: { source: "user" | "api"; items: Required<ChartItem>[] };
  change: { source: "user" | "api"; state: ChartState };
  render: { categories: number; series: number };
  error: { code: ErrorCode; requestId: string | number | null };
}

export interface Chart {
  readonly id: string;
  /** 사용자가 복제한 차트면 원본의 `id` */
  readonly from: string | null;
  readonly element: HTMLElement;
  /** 크게 보고 있는 방식 */
  readonly staged: ChartStage | null;
  readonly isOpen: boolean;
  /** 고른 항목 */
  readonly selection: Required<ChartItem>[];
  getState(): ChartState;
  /** 구성의 일부를 바꾼다. 달라진 것이 없으면 `false`다. */
  update(state: ChartState): boolean;
  /** 처음 구성으로 되돌린다. */
  reset(): boolean;
  show(): void;
  hide(): void;
  /** 지금 고른 셀 범위로 그린다. 쓸 수 있는 범위가 없으면 `false`다. */
  fromCells(): boolean;
  /** 표를 이 항목들로 좁힌다. 앞서 고른 것을 갈음한다. */
  select(items: ChartItem[]): void;
  clearSelection(): void;
  /** 표와 차트를 함께 새로 받는다. */
  refresh(): Promise<void>;
  /** 주기적인 갱신을 멈추고 잇는다. */
  pause(): void;
  resume(): Promise<void>;
  /** 표에서 떼어 크게 보인다. 새 창이 막혔으면 `false`다. 보기에는 저장하지 않는다. */
  expand(mode?: ChartStage): boolean;
  /** 원래 자리로 되돌린다. */
  collapse(): void;
  /** 화면의 구성 그대로 만든 파일. 내보낼 권한이 없으면 `ACCESS_DENIED`다. */
  toImage(format?: "svg" | "png" | "jpeg"): Promise<Blob>;
  /** 파일로 내려받는다. */
  saveImage(format?: "svg" | "png" | "jpeg"): Promise<void>;
  /** 그림을 클립보드에 넣는다. 보안 연결이어야 하고 `copy`와 `export` 권한이 모두 있어야 한다. */
  copyImage(): Promise<void>;
  readonly mayCopy: boolean;
  on<Name extends keyof ChartEvents>(name: Name, handler: (event: ChartEvents[Name]) => void): () => void;
  /** 차트를 떼고 표에 건 조건도 푼다. */
  destroy(): void;
}

/** 표나 피벗에 차트를 붙인다. 여러 번 부르면 여덟까지 붙는다. */
export function createChart(grid: OmgrGridElement | OmgrPivotElement, options: ChartOptions): Chart;
/** 표에 붙은 차트. 사용자가 더한 것도 있고, 화면에 놓인 차례다. */
export function getCharts(grid: OmgrGridElement | OmgrPivotElement): Chart[];
