// 차트 예제가 쓰는 만큼만 담은 ECharts. 실제 앱도 이렇게 골라 넣으면 묶음이 작아진다.
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GridComponent, MarkLineComponent, VisualMapPiecewiseComponent } from "echarts/components";
import { init, use } from "echarts/core";
import { LabelLayout } from "echarts/features";
import { SVGRenderer } from "echarts/renderers";

use([BarChart, LineChart, PieChart, ScatterChart, HeatmapChart, GridComponent, MarkLineComponent, VisualMapPiecewiseComponent, SVGRenderer, LabelLayout]);

export { init };
