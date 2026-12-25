import type { ElementRef, Injector, Signal, Type } from "@angular/core";
import type { CellKind, Column, GridOptions, Handler, HandlerMap, OmgrGridElement } from "./index.js";

/** 셀 컴포넌트가 받는 입력. 필요한 것만 `input()`으로 적는다. */
export interface CellInputs<Row extends object = Record<string, any>, Value = any, Options = Record<string, any>> {
  value: Value;
  row: Row;
  /** 열 키 */
  column: string;
  /** 열의 `cell`에 `component`와 함께 적은 나머지 값 */
  options: Options;
}

export type ComponentCell = { component: Type<unknown>; [option: string]: unknown };

type WithComponent<Item, Row extends object> = Item extends { cell?: CellKind<Row> } ? Omit<Item, "cell"> & { cell?: CellKind<Row> | ComponentCell } : Item;

type Events = { [Name in keyof HandlerMap as `on${Capitalize<Name>}`]?: Handler<Name> };

type Common<Options, Row extends object> = Options extends unknown ? Omit<Options, "columns"> & { columns: WithComponent<Column<Row>, Row>[] } : never;

export type GridProps<Row extends object = Record<string, any>> = Common<GridOptions<Row>, Row> & Events & { onReady?: (grid: OmgrGridElement) => void };

/**
 * 표를 `host` 안에 만들고, `props`가 읽은 신호가 바뀌면 바뀐 옵션만 넘긴다. 컴포넌트의 필드처럼 주입할 수 있는 곳에서 부른다.
 * 돌려주는 신호는 준비된 표다. 준비되기 전과 없앤 뒤에는 `null`이다. `plugins`와 `initialState`는 처음 값만 쓴다.
 */
export function injectGrid<Row extends object = Record<string, any>>(
  host: Signal<ElementRef<HTMLElement> | HTMLElement | undefined>, props: () => GridProps<Row>, options?: { injector?: Injector },
): Signal<OmgrGridElement | null>;
