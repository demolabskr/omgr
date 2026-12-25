import type { ComponentType, CSSProperties, ForwardRefExoticComponent, RefAttributes } from "react";
import type { CellKind, Column, GridOptions, Handler, HandlerMap, OmgrGridElement, PluginRef } from "./index.js";

/** 셀 컴포넌트가 받는 속성. 바깥의 Context를 그대로 쓴다. */
export interface CellProps<Row extends object = Record<string, any>, Value = any, Options = Record<string, any>> {
  value: Value;
  row: Row;
  /** 열 키 */
  column: string;
  /** 열의 `cell`에 `component`와 함께 적은 나머지 값 */
  options: Options;
}

export type ComponentCell<Row extends object = Record<string, any>> = { component: ComponentType<CellProps<Row>>; [option: string]: unknown };

type WithComponent<Item, Row extends object> = Item extends { cell?: CellKind<Row> } ? Omit<Item, "cell"> & { cell?: CellKind<Row> | ComponentCell<Row> } : Item;

type Events = { [Name in keyof HandlerMap as `on${Capitalize<Name>}`]?: Handler<Name> };

type Common<Options, Row extends object> = Options extends unknown ? Omit<Options, "columns"> & { columns: WithComponent<Column<Row>, Row>[] } : never;

export type OmgrGridProps<Row extends object = Record<string, any>> = Common<GridOptions<Row>, Row> & Events & {
  className?: string;
  style?: CSSProperties;
  id?: string;
  /** 표가 준비됐다. `ref`로도 같은 표를 받는다. */
  onReady?: (grid: OmgrGridElement) => void;
};

/** 옵션을 속성으로 받는 표. `plugins`와 `initialState`는 처음 값만 쓴다. */
export const OmgrGrid: ForwardRefExoticComponent<OmgrGridProps<any> & RefAttributes<OmgrGridElement>>;
export type { PluginRef };
