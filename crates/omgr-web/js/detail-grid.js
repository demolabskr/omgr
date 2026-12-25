// 행 아래에 펼치는 독립된 표. 정렬, 쪽과 선택은 저마다 갖고 상위 행의 권한만 따른다.

import { OmgrError } from "./core.js";
import { h } from "./dom.js";

/** 표 요소에 다는 표시. 행이 화면 밖으로 나가 잠시 떼여도 화면을 없애지 않는다. */
export const KEEP = Symbol("omgr.keep");

/** 이벤트가 표 안에 든 다른 표에서 왔는지. 안쪽 표가 맡은 조작을 바깥 표가 다시 처리하지 않게 한다. */
export function isInner(host, target) {
  const root = target instanceof Element ? target.closest(".omgr-root") : null;
  return root !== null && root !== host && host.contains(root);
}

/** `make(options)`는 붙이지 않은 표 `{ grid, isDirty }`를 만든다. 접으면 `signal`이 끊긴다. */
export async function openDetailGrid(view, request, { signal }, make) {
  const given = await view.options.detailGrid(request, { signal });
  if (signal.aborted) return null;
  if (typeof given !== "object" || given === null) throw new OmgrError("OPTION_INVALID", "detailGrid");
  const { locale } = view.options;
  const { grid, isDirty } = await make({ locale, theme: view.theme, density: view.density, storage: null, layout: { preset: "simple" }, ...given });
  // 떼인 동안 브라우저가 스크롤 위치를 잊는다.
  let spot = null;
  grid[KEEP] = {
    isDirty,
    own: given.theme !== undefined,
    returned: () => {
      const scroll = grid.querySelector(".omgr-scroll");
      if (scroll && spot) scroll.scrollTo(spot);
    },
  };
  const place = h("div", { className: "omgr-detail-grid" }, grid);
  place.addEventListener("scroll", (event) => {
    // 이 표 안에 또 펼친 표의 스크롤도 여기를 지난다.
    if (event.target === grid.querySelector(".omgr-scroll") && grid.isConnected) spot = { left: event.target.scrollLeft, top: event.target.scrollTop };
  }, true);
  const close = () => {
    delete grid[KEEP];
    grid.destroy();
  };
  if (signal.aborted) close();
  else signal.addEventListener("abort", close, { once: true });
  return { place, grid };
}
