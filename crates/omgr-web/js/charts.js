// `omgr/charts` 진입점. 차트를 쓰지 않는 앱은 이 파일도 차트 엔진도 내려받지 않는다.

import { ChartBoard } from "./chart-board.js";
import { OmgrError } from "./core.js";
import { CHART } from "./link.js";

const isGrid = (grid) => typeof grid?.on === "function" && "omgr-grid omgr-pivot".includes(grid.localName ?? "-");

/** 표나 피벗에 차트를 붙인다. `options.engine`은 앱이 설치한 ECharts다. 여러 번 부르면 그만큼 붙는다. */
export function createChart(grid, options) {
  if (!isGrid(grid)) throw new OmgrError("OPTION_INVALID", "grid");
  return (grid[CHART] ?? new ChartBoard(grid)).add(options);
}

/** 표에 붙은 차트. 사용자가 더한 것도 있고, 화면에 놓인 차례다. */
export function getCharts(grid) {
  if (!isGrid(grid)) throw new OmgrError("OPTION_INVALID", "grid");
  return grid[CHART]?.list ?? [];
}
