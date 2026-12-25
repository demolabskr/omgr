// Vue 연결. Vue는 앱이 설치한 것을 쓴다.

import { camelize, defineComponent, h, isReactive, onBeforeUnmount, onMounted, onUpdated, shallowRef, Teleport, toRaw, watch } from "vue";
import { Binding, CellStore, METHODS, Properties } from "./binding.js";

const OWN = ["class", "style", "id", "onReady"];

/** 반응형 껍데기를 벗긴다. 표는 원래 자료를 읽고 복사한다. */
const plainRows = (rows) => (Array.isArray(rows) ? toRaw(rows).map(toRaw) : rows);

function readAttrs(attrs) {
  return Object.fromEntries(Object.entries(attrs).filter(([name]) => !OWN.includes(name)).map(([name, value]) => {
    const key = camelize(name);
    // `@select`를 여러 번 적으면 배열로 온다. 하나라도 거절하면 거절이다.
    if (/^on[A-Z]/.test(key) && Array.isArray(value)) return [key, (event) => value.map((run) => run(event)).find((answer) => answer !== undefined)];
    // 값 없이 적은 속성은 켠 것이다.
    return [key, value === "" ? true : value];
  }));
}

export const OmgrGrid = defineComponent({
  name: "OmgrGrid",
  inheritAttrs: false,
  setup(_, { attrs, expose }) {
    const holder = shallowRef(null);
    const store = new CellStore();
    const cells = shallowRef([]);
    const failure = shallowRef(null);
    const properties = new Properties(store);
    let binding = null;
    let grid = null;
    let read = null;
    let rows = null;

    const off = store.subscribe(() => { cells.value = store.read(); });
    const withRows = () => ({ ...read, rows });
    const push = () => binding?.update(withRows());

    onMounted(() => {
      binding = new Binding(holder.value, withRows(), {
        ready: (element) => {
          grid = element;
          attrs.onReady?.(element);
        },
        failed: (error) => {
          if (attrs.onError) attrs.onError({ name: "error", code: error?.code ?? "UNKNOWN", path: error?.path ?? null, requestId: null });
          else failure.value = error;
        },
      });
    });
    onUpdated(push);
    onBeforeUnmount(() => {
      off();
      binding?.close();
      binding = null;
      grid = null;
    });

    // `rows.value.push(…)`나 `rows.value[0].name = …`처럼 제자리에서 바꾼 것도 듣는다. 큰 자료는 `shallowRef`로 주면 배열을 바꿀 때만 본다.
    const given = shallowRef(attrs.rows);
    rows = plainRows(attrs.rows);
    watch(() => {
      const list = given.value;
      if (isReactive(list)) for (const row of list) if (row && typeof row === "object") for (const name in row) void row[name];
      return isReactive(list) ? Symbol() : list;
    }, () => {
      rows = plainRows(given.value);
      push();
    }, { flush: "post" });

    expose(Object.defineProperty(
      Object.fromEntries(METHODS.map((name) => [name, (...args) => grid?.[name](...args)])),
      "element", { get: () => grid, enumerable: true },
    ));

    return () => {
      if (failure.value) throw failure.value;
      if (toRaw(given.value) !== toRaw(attrs.rows)) given.value = attrs.rows;
      const { rows: _rows, ...rest } = readAttrs(attrs);
      read = properties.read(rest);
      return [
        h("div", { ref: holder, class: attrs.class, style: attrs.style, id: attrs.id }),
        ...cells.value.map((entry) => {
          const { component, options } = entry.current();
          return h(Teleport, { key: entry.id, to: entry.element }, [h(component, { ...entry.info, options })]);
        }),
      ];
    };
  },
});
