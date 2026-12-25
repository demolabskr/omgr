// Angular 연결. Angular는 앱이 설치한 것을 쓴다.
// 컴포넌트가 아니라 함수로 둔다. 컴포넌트는 앱의 Angular 판에 맞춰 미리 컴파일해 나눠 주어야 하지만, 함수는 앱의 컴파일 방식과 관계없이 그대로 쓴다.

import { ApplicationRef, createComponent, DestroyRef, effect, EnvironmentInjector, ErrorHandler, inject, Injector, reflectComponentType, signal, untracked } from "@angular/core";
import { Binding, CellStore, Properties } from "./binding.js";

/** 셀 컴포넌트를 만들고, 바뀐 입력을 넘기고, 없앤다. */
class Cells {
  #store;
  #app;
  #inside;
  #made = new Map();

  constructor(store, { app, inside }) {
    this.#store = store;
    this.#app = app;
    this.#inside = inside;
  }

  draw() {
    const list = this.#store.read();
    let failure = null;
    const kept = new Set(list.map(({ id }) => id));
    for (const [id] of this.#made) if (!kept.has(id)) this.#drop(id);
    for (const entry of list) {
      const { component, options } = entry.current();
      try {
        if (this.#made.get(entry.id)?.component !== component) this.#make(entry, component);
        const { view, inputs } = this.#made.get(entry.id);
        // 적지 않은 입력을 넘기면 Angular가 거절한다.
        for (const [name, value] of Object.entries({ ...entry.info, options })) if (inputs.has(name)) view.setInput(name, value);
      } catch (error) {
        // 셀 하나가 잘못돼도 나머지는 그린다.
        failure ??= { error };
      }
    }
    if (failure) throw failure.error;
  }

  #make(entry, component) {
    this.#drop(entry.id);
    const at = document.createElement("div");
    at.className = "omgr-component";
    entry.element.append(at);
    let view;
    try {
      view = createComponent(component, { ...this.#inside, hostElement: at });
    } catch (error) {
      at.remove();
      throw error;
    }
    this.#app.attachView(view.hostView);
    this.#made.set(entry.id, { component, view, at, inputs: new Set(reflectComponentType(component).inputs.map(({ templateName }) => templateName)) });
  }

  #drop(id) {
    const made = this.#made.get(id);
    if (!made) return;
    this.#made.delete(id);
    made.view.destroy();
    made.at.remove();
  }

  close() {
    for (const id of [...this.#made.keys()]) this.#drop(id);
  }
}

/**
 * 표를 `host` 안에 만들고 신호가 바뀔 때마다 바뀐 옵션만 넘긴다. 컴포넌트의 필드에서 부른다.
 * `host`는 `viewChild`의 신호, `props`는 옵션과 `onSelect` 같은 처리기를 돌려주는 함수다.
 */
export function injectGrid(host, props, { injector = inject(Injector) } = {}) {
  const store = new CellStore();
  const properties = new Properties(store);
  const errors = injector.get(ErrorHandler);
  const cells = new Cells(store, { app: injector.get(ApplicationRef), inside: { environmentInjector: injector.get(EnvironmentInjector), elementInjector: injector } });
  const grid = signal(null);
  let latest = {};
  let place = null;
  let binding = null;

  const close = () => {
    binding?.close();
    binding = null;
    place = null;
    grid.set(null);
  };
  const off = store.subscribe(() => {
    try {
      cells.draw();
    } catch (error) {
      errors.handleError(error);
    }
  });

  effect(() => {
    const found = host();
    const at = found?.nativeElement ?? found ?? null;
    const { onReady, ...rest } = props();
    latest = { onReady, onError: rest.onError };
    const read = properties.read(rest);
    untracked(() => {
      // `@if`로 자리를 없앴다가 다시 만들면 표도 새로 만든다.
      if (at !== place) close();
      if (!at) return;
      if (binding) {
        binding.update(read);
        return;
      }
      place = at;
      binding = new Binding(at, read, {
        ready: (element) => {
          grid.set(element);
          latest.onReady?.(element);
        },
        failed: (error) => {
          if (latest.onError) latest.onError({ name: "error", code: error?.code ?? "UNKNOWN", path: error?.path ?? null, requestId: null });
          else errors.handleError(error);
        },
      });
    });
  }, { injector });

  injector.get(DestroyRef).onDestroy(() => {
    off();
    close();
    cells.close();
  });
  return grid.asReadonly();
}
