// 터치로 셀 범위를 넓히는 손잡이. 마우스에서는 나타나지 않는다.

import { h } from "./dom.js";

export class TouchHandle {
  #view;
  #touch = false;

  constructor(view) {
    this.#view = view;
    this.element = h("div", { className: "omgr-touch-handle", hidden: "", "aria-hidden": "true", on: { pointerdown: (event) => this.#onPress(event) } });
  }

  /** `scroll`의 포인터가 터치일 때만 손잡이를 보인다. */
  attach(scroll) {
    scroll.append(this.element);
    scroll.addEventListener("pointerdown", (event) => {
      this.#touch = event.pointerType === "touch";
      if (!this.#touch) this.element.hidden = true;
    }, true);
  }

  /** 마지막으로 누른 것이 손가락인지 */
  get on() {
    return this.#touch;
  }

  /** 마지막으로 고른 범위의 아래쪽 끝 셀에 붙인다. */
  render() {
    const { snapshot } = this.#view.cells;
    const last = snapshot.areas.at(-1);
    const place = last ? { row: last.bottom, column: last.right } : snapshot.current;
    const cell = this.#touch && place ? this.#view.rows.cell(place.row, place.column) : null;
    this.element.hidden = !cell;
    if (!cell) return;
    const { scroll } = this.#view;
    const [box, frame] = [cell.getBoundingClientRect(), scroll.getBoundingClientRect()];
    this.element.style.left = `${(this.#view.rtl ? box.left : box.right) - frame.left - scroll.clientLeft + scroll.scrollLeft}px`;
    this.element.style.top = `${box.bottom - frame.top - scroll.clientTop + scroll.scrollTop}px`;
  }

  #onPress(event) {
    event.preventDefault();
    event.stopPropagation();
    const { element } = this;
    const { cells } = this.#view;
    element.setPointerCapture(event.pointerId);
    cells.beginDrag(event);
    const move = (next) => cells.dragTo(next);
    const end = () => {
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", end);
      element.removeEventListener("pointercancel", end);
      cells.finishDrag();
      this.render();
    };
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", end);
    element.addEventListener("pointercancel", end);
  }
}
