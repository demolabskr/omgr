// 화면 전체를 준비하는 동안의 스피너. 모듈을 내려받기 전에 보여야 하므로 표 없이 그린다.
// 표가 놓이거나 앱이 화면을 직접 덮으면 걷는다. 그 뒤로는 영역마다의 스피너가 맡는다.
(() => {
  const cover = document.createElement("div");
  cover.className = "omgr-veil omgr-veil-full";
  cover.setAttribute("role", "status");
  cover.innerHTML = '<div class="omgr-veil-stage"><span class="omgr-spinner"></span><span class="omgr-veil-text">화면을 준비하는 중입니다.</span></div>';
  document.body.prepend(cover);
  const watcher = new MutationObserver(() => { if (document.querySelector(".omgr-root, .omgr-pending") || document.querySelectorAll(".omgr-veil-full").length > 1) finish(); });
  const late = setTimeout(finish, 20_000);
  function finish() {
    watcher.disconnect();
    clearTimeout(late);
    cover.remove();
  }
  watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  // 준비하지 못했으면 화면이 까닭을 알릴 수 있게 걷는다.
  for (const name of ["error", "unhandledrejection"]) addEventListener(name, finish, { once: true, capture: true });
})();
