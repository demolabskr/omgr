// 도구 모음에서 여닫는 창(표 설정, 저장한 보기, 작업 목록). 한 번에 하나만 열고, 옆 패널에 넣은 창은 옆 패널이 여닫는다.

import { OmgrError } from "./core.js";

export class PanelWindows {
  #view;
  #sources;

  /**
   * `sources`는 명령의 이름마다 `{ tab, now }`이다. `tab`은 옆 패널의 탭이고, `now()`는 지금 화면의
   * `{ element, isOpen, show, hide, focus }`다. `show()`는 초점을 옮기지 않는다. 쓰지 않는 기능이면 null이다. 언어를 바꾸면 화면을 새로 만들므로 그때마다 묻는다.
   */
  constructor(view, sources) {
    this.#view = view;
    this.#sources = new Map(Object.entries(sources));
  }

  /** 옆 패널에 넣지 않은 창: 이름 → 지금 화면 */
  get #loose() {
    const found = new Map();
    for (const [name, { tab, now }] of this.#sources) {
      const panel = this.#view.side?.has(tab) ? null : now();
      if (panel) found.set(name, panel);
    }
    return found;
  }

  /** 표의 위쪽에 놓을 요소 */
  get elements() {
    return [...this.#loose.values()].map(({ element }) => element);
  }

  /** 옆 패널이 품을 수 있는 화면: 탭 → 지금 화면. 쓰지 않는 기능이면 null이다. */
  get tabs() {
    return Object.fromEntries([...this.#sources.values()].map(({ tab, now }) => [tab, now()]));
  }

  /** 열려 있는 창의 이름. 옆 패널에 넣은 것은 그 패널이 기억한다. */
  get opened() {
    return [...this.#loose].filter(([, { isOpen }]) => isOpen).map(([name]) => name);
  }

  /** 화면을 다시 만든 뒤 열려 있던 창을 되살린다. 그사이 옆 패널로 들어갔으면 그 탭을 연다. 초점은 옮기지 않는다. */
  restore(names) {
    for (const name of names) {
      const { tab, now } = this.#sources.get(name);
      if (this.#view.side?.has(tab)) this.#view.side.open(tab, { keep: false, focus: false });
      else now()?.show();
    }
  }

  toggle(name) {
    if (this.#sources.get(name).now().isOpen) this.close(name);
    else this.open(name);
  }

  open(name) {
    const { tab, now } = this.#sources.get(name);
    const panel = now();
    if (!panel) throw new OmgrError("FEATURE_NOT_CONNECTED");
    const view = this.#view;
    if (view.side?.has(tab)) view.side.open(tab);
    else {
      for (const [other, loose] of this.#loose) if (other !== name && loose.isOpen) loose.hide();
      panel.show();
      view.appear(panel.element);
      panel.focus();
    }
    view.commit();
  }

  /** 닫는다. 초점이 창 안에 있었으면 연 단추로 돌아간다. */
  close(name) {
    const { tab, now } = this.#sources.get(name);
    const view = this.#view;
    if (view.side?.current === tab) {
      view.side.close();
      return;
    }
    const panel = now();
    const inside = panel.element.contains(view.host.getRootNode().activeElement);
    panel.hide();
    view.bar?.render();
    if (inside) view.focusCommand(name);
  }

  /** 권한을 잃었다. 볼 수 없는 것이 든 창을 닫는다. */
  closeAll() {
    for (const [name, { now }] of this.#sources) if (now()?.isOpen) this.close(name);
  }
}
