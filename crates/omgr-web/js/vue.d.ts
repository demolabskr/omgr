import type { Component, DefineComponent, StyleValue } from "vue";
import type { CellKind, Column, GridOptions, Handler, HandlerMap, OmgrGridElement } from "./index.js";

/** 셀 컴포넌트가 받는 속성. 바깥의 `provide`를 그대로 쓴다. */
export interface CellProps<Row extends object = Record<string, any>, Value = any, Options = Record<string, any>> {
  value: Value;
  row: Row;
  /** 열 키 */
  column: string;
  /** 열의 `cell`에 `component`와 함께 적은 나머지 값 */
  options: Options;
}

export type ComponentCell = { component: Component; [option: string]: unknown };

type WithComponent<Item, Row extends object> = Item extends { cell?: CellKind<Row> } ? Omit<Item, "cell"> & { cell?: CellKind<Row> | ComponentCell } : Item;

type Events = { [Name in keyof HandlerMap as `on${Capitalize<Name>}`]?: Handler<Name> };

type Common<Options, Row extends object> = Options extends unknown ? Omit<Options, "columns"> & { columns: WithComponent<Column<Row>, Row>[] } : never;

export type OmgrGridProps<Row extends object = Record<string, any>> = Common<GridOptions<Row>, Row> & Events & {
  class?: unknown;
  style?: StyleValue;
  id?: string;
  onReady?: (grid: OmgrGridElement) => void;
};

type Methods = { [Name in keyof OmgrGridElement as Name extends keyof HTMLElement | "destroy" ? never : OmgrGridElement[Name] extends (...args: any[]) => unknown ? Name : never]: OmgrGridElement[Name] };

/** `ref`로 얻는 것. 표가 준비되기 전에는 메서드가 아무 일도 하지 않고 `undefined`를 돌려준다. */
export interface OmgrGridExposed extends Methods {
  readonly element: OmgrGridElement | null;
}

/** 옵션을 속성으로 받는 표. `plugins`와 `initialState`는 처음 값만 쓴다. */
export const OmgrGrid: DefineComponent<OmgrGridProps<any>, OmgrGridExposed>;
