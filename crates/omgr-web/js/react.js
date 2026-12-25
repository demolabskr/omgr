// React 연결. React는 앱이 설치한 것을 쓴다.

import { createElement, forwardRef, Fragment, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Binding, CellStore, Properties } from "./binding.js";

const OWN = ["className", "style", "id", "onReady", "children"];

/** 셀마다 바깥의 Context가 그대로 이어지는 portal로 그린다. */
const Cell = memo(({ entry: { info }, current: { component: Component, options } }) => createElement(Component, { ...info, options }));

function Cells({ store }) {
  const entries = useSyncExternalStore(store.subscribe, store.read, store.read);
  return createElement(Fragment, null, entries.map((entry) => createPortal(createElement(Cell, { entry, current: entry.current() }), entry.element, String(entry.id))));
}

export const OmgrGrid = forwardRef(function OmgrGrid(props, ref) {
  const holder = useRef(null);
  const [{ store, properties }] = useState(() => {
    const made = new CellStore();
    return { store: made, properties: new Properties(made) };
  });
  const binding = useRef(null);
  const [grid, setGrid] = useState(null);
  const [failure, setFailure] = useState(null);
  const latest = useRef(props);

  const { className, style, id } = props;
  const read = () => properties.read(Object.fromEntries(Object.entries(latest.current).filter(([name]) => !OWN.includes(name))));

  useLayoutEffect(() => { latest.current = props; });

  // 개발 모드의 StrictMode는 만들고 없애기를 한 번 더 한다. 그때마다 새 표를 만들고 앞의 것은 없앤다.
  useEffect(() => {
    const made = new Binding(holder.current, read(), {
      ready: (element) => {
        setGrid(element);
        latest.current.onReady?.(element);
      },
      failed: (error) => {
        // 받는 곳이 없으면 Error Boundary가 잡도록 그리는 중에 던진다.
        if (latest.current.onError) latest.current.onError({ name: "error", code: error?.code ?? "UNKNOWN", path: error?.path ?? null, requestId: null });
        else setFailure({ error });
      },
    });
    binding.current = made;
    return () => {
      binding.current = null;
      made.close();
      setGrid(null);
    };
  }, []);

  useEffect(() => { binding.current?.update(read()); }, [props]);
  useImperativeHandle(ref, () => grid, [grid]);

  if (failure) throw failure.error;
  return createElement(Fragment, null, createElement("div", { ref: holder, className, style, id }), createElement(Cells, { store }));
});
