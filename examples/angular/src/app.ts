import { Component, type ElementRef, inject, signal, viewChild } from "@angular/core";
import { injectGrid } from "omgr/angular";
import { base, columns, makeRows } from "../../frameworks/src/shared.js";
import { Greeting, Owner } from "./owner";

@Component({
  selector: "app-root",
  providers: [Greeting],
  template: `
    <p id="picked">{{ picked() }}개 선택</p>
    <p id="hello">{{ hello().join() }}</p>
    <button type="button" (click)="renders.set(renders() + 1)">다시 그리기 {{ renders() }}</button>
    <button type="button" (click)="greeting.text.set('안녕 ')">인사 바꾸기</button>
    <button type="button" (click)="rows.set(makeRows(5, 100))">자료 바꾸기</button>
    <button type="button" (click)="narrow.set(!narrow())">좁게</button>
    <button type="button" (click)="shown.set(!shown())">표 없애기</button>
    <button type="button" (click)="grid()?.setSort('hours', 'desc')">시간 순서</button>
    @if (shown()) { <div #box class="grid"></div> }
  `,
})
export class App {
  readonly makeRows = makeRows;
  readonly greeting = inject(Greeting);
  readonly rows = signal(makeRows());
  readonly picked = signal(0);
  readonly hello = signal<string[]>([]);
  readonly narrow = signal(false);
  readonly shown = signal(true);
  readonly renders = signal(0);
  readonly box = viewChild<ElementRef<HTMLElement>>("box");

  readonly grid = injectGrid(this.box, () => ({
    ...base,
    rows: this.rows(),
    density: this.narrow() ? "compact" : "standard",
    columns: columns.map((column) => (column.key === "owner"
      ? { ...column, cell: { component: Owner, onHello: (key: string) => this.hello.update((list) => [...list, `${key}/${this.renders()}`]) } } : column)) as never,
    onSelect: ({ count }) => this.picked.set(count),
    onReady: (element) => Object.assign(window, { grid: element, made: ((window as unknown as { made?: number }).made ?? 0) + 1 }),
  }));
}
