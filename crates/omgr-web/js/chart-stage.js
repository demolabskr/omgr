// 차트를 표에서 떼어 크게 보인다: 창, 전체 화면과 새 창. 닫으면 원래 자리로 돌아간다.

import { h } from "./dom.js";

export const STAGES = Object.freeze(["dialog", "full", "window"]);

/** 새 창에는 이 문서의 스타일이 없다. */
function dress(page, title) {
  const { documentElement: from } = document;
  const { documentElement: to, head, body } = page.document;
  page.document.title = title;
  for (const name of ["lang", "dir", "class", "data-theme"]) if (from.hasAttribute(name)) to.setAttribute(name, from.getAttribute(name));
  const base = h("base", { href: document.baseURI });
  head.append(base, ...[...document.querySelectorAll('link[rel~="stylesheet"], style')].map((node) => page.document.importNode(node, true)));
  // 스크립트로 붙인 스타일은 다른 문서가 그대로 쓸 수 없어 글자로 옮긴다.
  for (const sheet of document.adoptedStyleSheets) {
    const style = h("style");
    style.textContent = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
    head.append(style);
  }
  Object.assign(body.style, { margin: "0", minWidth: "0", display: "block" });
}

/**
 * `root`를 크게 보일 자리로 옮긴다. 팝업이 막혔으면 null이다.
 * 돌려준 `close()`는 자리만 치운다. 사용자가 닫으면 `closed()`를 부른다.
 */
export function openStage(mode, { root, title, closed }) {
  if (mode === "window") {
    const page = window.open("", "", "popup,width=960,height=640");
    if (!page) return null;
    dress(page, title);
    const host = h("div", { className: "omgr-chart-stage", "data-mode": mode }, root);
    page.document.body.append(host);
    // 새 창을 닫으면 문서가 사라지기 전에 차트를 되찾는다.
    page.addEventListener("pagehide", closed, { once: true });
    const leave = () => page.close();
    window.addEventListener("pagehide", leave, { once: true });
    return {
      mode,
      close() {
        page.removeEventListener("pagehide", closed);
        window.removeEventListener("pagehide", leave);
        page.close();
      },
    };
  }
  const host = h("dialog", { className: "omgr-chart-stage", "data-mode": mode, "aria-label": title }, root);
  document.body.append(host);
  host.showModal();
  host.addEventListener("close", closed);
  // 바깥을 누르면 닫는다. 안에서 끌다가 밖에서 뗀 것은 누른 것이 아니다.
  host.addEventListener("pointerdown", (event) => { if (event.target === host) closed(); });
  const left = () => { if (!document.fullscreenElement) closed(); };
  if (mode === "full" && host.requestFullscreen) {
    // 전체 화면을 막은 곳에서는 창을 화면에 꽉 채운 채로 둔다.
    host.requestFullscreen().then(() => host.addEventListener("fullscreenchange", left), () => {});
  }
  return {
    mode,
    close() {
      host.removeEventListener("close", closed);
      host.removeEventListener("fullscreenchange", left);
      if (document.fullscreenElement === host) document.exitFullscreen().catch(() => {});
      if (host.open) host.close();
      host.remove();
    },
  };
}
