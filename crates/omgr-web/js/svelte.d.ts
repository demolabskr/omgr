import type { Component } from "svelte";
import type { CellKind, Column, GridOptions, Handler, HandlerMap, OmgrGridElement } from "./index.js";

/** 셀 컴포넌트가 받는 속성. 바깥의 context를 그대로 쓴다. */
export interface CellProps<Row extends object = Record<string, any>, Value = any, Options = Record<string, any>> {
  value: Value;
  row: Row;
  /** 열 키 */
  column: string;
  /** 열의 `cell`에 `component`와 함께 적은 나머지 값 */
  options: Options;
}

export type ComponentCell = { component: Component<any, any, any>; [option: string]: unknown };

type WithComponent<Item, Row extends object> = Item extends { cell?: CellKind<Row> } ? Omit<Item, "cell"> & { cell?: CellKind<Row> | ComponentCell } : Item;

type Events = { [Name in keyof HandlerMap as `on${Capitalize<Name>}`]?: Handler<Name> };

type Common<Options, Row extends object> = Options extends unknown ? Omit<Options, "columns"> & { columns: WithComponent<Column<Row>, Row>[] } : never;

export type OmgrGridProps<Row extends object = Record<string, any>> = Common<GridOptions<Row>, Row> & Events & {
  class?: string;
  style?: string;
  id?: string;
  /** `bind:grid`로 받는 표. 준비되기 전과 없앤 뒤에는 `null`이다. */
  grid?: OmgrGridElement | null;
  onReady?: (grid: OmgrGridElement) => void;
};

/** 옵션을 속성으로 받는 표. `plugins`와 `initialState`는 처음 값만 쓴다. */
export const OmgrGrid: Component<OmgrGridProps<any>, {}, "grid">;
