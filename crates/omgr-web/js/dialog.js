// 표 안에 여는 창을 여닫는 규칙. 초점을 돌려주고, 표를 없애거나 화면을 다시 만들 때 남은 창을 닫는다.

/** 표의 요소 → 그 표에 열린 창을 닫는 함수 */
const opened = new WeakMap();

/**
 * 창을 열고 `{ element, close }`를 돌려준다. 닫으면 앞서 초점이 있던 자리로 돌아가고 `closed()`를 부른다.
 * `leave`는 사용자가 닫으려 할 때 대신 부를 함수다. 주지 않으면 바로 닫는다.
 */
export function openDialog({ host, components, t }, { label, content, closed = () => {}, leave = null }) {
  const before = host.getRootNode().activeElement;
  const all = opened.get(host) ?? new Set();
  opened.set(host, all);
  const close = () => {
    if (!all.delete(close)) return;
    dialog.set({ open: false });
    dialog.element.remove();
    dialog.dispose?.();
    if (before?.isConnected) before.focus({ preventScroll: true });
    closed();
  };
  const dialog = components.dialog({ label, content, close: leave ?? close, closeLabel: t("panelClose") });
  all.add(close);
  host.append(dialog.element);
  dialog.set({ open: true });
  return { element: dialog.element, close };
}

/** 그 표에 열린 창을 나중에 연 것부터 모두 닫는다. 답을 기다리던 쪽은 그만둔 것으로 받는다. */
export function closeDialogs(host) {
  for (const close of [...(opened.get(host) ?? [])].reverse()) close();
}
