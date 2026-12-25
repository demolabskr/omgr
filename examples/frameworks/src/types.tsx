// 형 검사만 한다. 실행하지 않는다.
import { useRef } from "react";
import { definePlugin, linkGrids, type OmgrGridElement } from "omgr";
import { OmgrGrid, type CellProps } from "omgr/react";
import { OmgrGrid as SvelteGrid, type OmgrGridProps as SvelteProps } from "omgr/svelte";
import { OmgrGrid as VueGrid, type OmgrGridExposed } from "omgr/vue";

interface Job { key: string; title: string; hours: number }

const Title = ({ value, row, options }: CellProps<Job, string, { bold?: boolean }>) => (options.bold ? <b>{value}</b> : <span>{row.title}</span>);

export function Jobs({ rows }: { rows: Job[] }) {
  const grid = useRef<OmgrGridElement>(null);
  return (
    <OmgrGrid
      ref={grid} rowKey="key" rows={rows} className="jobs"
      columns={[{ key: "title", title: "업무", cell: { component: Title, bold: true } }, { key: "hours", title: "시간", type: "number" }]}
      onSelect={({ count }) => count.toFixed()} onBeforeSave={({ changes }) => changes.length > 0} onReady={(element) => element.refresh()}
    />
  );
}

// @ts-expect-error 없는 이벤트의 값이다.
export const wrong = <OmgrGrid rows={[]} columns={[]} onSelect={({ nothing }) => nothing} />;

export function refreshVue(grid: OmgrGridExposed) {
  grid.refresh();
  return grid.element?.getPlugins().length ?? 0;
}
export const component = VueGrid;

export const svelte = SvelteGrid;
export const svelteProps: SvelteProps<Job> = { rows: [], rowKey: "key", columns: [{ key: "title", title: "업무", cell: { component: SvelteGrid } }], onSelect: ({ count }) => count.toFixed(), class: "jobs" };

export const plugin = definePlugin<{ max: number }>({ id: "a", version: "1.0.0", setup: ({ settings, grid }) => ({ functions: { most: () => settings.max }, dispose: () => grid.clearSelection() }) });
export const link = (one: OmgrGridElement, other: OmgrGridElement) => linkGrids(one, other, { detail: true, events: ["select"] });
