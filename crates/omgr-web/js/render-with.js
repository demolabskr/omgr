// `render(element, props) => 해제 함수` 형식의 함수를 사용자 정의 셀로 바꾼다. React와 Vue는 이것으로 연결한다.

import { OmgrError } from "./core.js";

export function renderWith(render) {
  if (typeof render !== "function") throw new OmgrError("OPTION_INVALID", "renderWith");
  const cleanupOf = (result) => (typeof result === "function" ? result : null);
  return {
    kind: "custom",
    mount(element, props) {
      return { element, cleanup: cleanupOf(render(element, props)) };
    },
    // 값이 바뀔 때는 다시 그리기만 한다. 해제 함수를 부르면 방금 그린 것이나 화면의 상태까지 사라진다.
    update(state, props) {
      state.cleanup = cleanupOf(render(state.element, props)) ?? state.cleanup;
    },
    unmount(state) {
      const { cleanup } = state;
      state.cleanup = null;
      cleanup?.();
    },
  };
}
