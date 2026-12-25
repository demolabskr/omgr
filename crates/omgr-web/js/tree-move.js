// 계층에서 행을 옮긴다. 끌기, 명령과 API가 모두 같은 확인과 저장을 거친다. 저장이 끝난 뒤에만 화면을 바꾼다.

import { codeOf } from "./core.js";
import { h, setText } from "./dom.js";
import { confirmDialog } from "./edit-dialog.js";
import { isInner } from "./detail-grid.js";
import { anchor, chain, isSame, isUnder, PLACES, topmost, wayBack } from "./move-model.js";

/** 이만큼 움직여야 끌기로 본다(px). */
const DRAG_DISTANCE = 4;
/** 접힌 행 위에 머물면 펼치는 시간(ms) */
const UNFOLD = 700;
/** 표의 끝에서 저절로 스크롤하는 구역과 한 번에 움직이는 거리(px) */
const EDGE = 40;
const STRIDE = 12;
/** 손잡이의 가운데는 그 단계의 글자보다 이만큼 왼쪽이다(px). */
const GRIP = 30;
/** 행의 위아래 이만큼은 형제 사이로 본다. 나머지는 그 행의 아래다. */
const RIM = 0.28;

const isRelocation = (move) => typeof move === "object" && move !== null && typeof move.key === "string"
  && (move.parent === null || typeof move.parent === "string") && ((move.place ?? null) === null || PLACES.includes(move.place));

export class TreeMove {
  #view;
  /** 저장을 기다리는 행 */
  #moving = new Set();
  #controller = new AbortController();
  /** «옮길 행으로 집기»로 집은 행 */
  #held = [];
  #drag = null;
  #line = h("div", { className: "omgr-move-line", hidden: "", "aria-hidden": "true" });
  #chip = h("div", { className: "omgr-move-chip", hidden: "", "aria-hidden": "true" }, h("strong", {}), h("span", {}));

  constructor(view) {
    this.#view = view;
  }

  get #option() {
    return this.#view.options.tree.move;
  }

  get #local() {
    return this.#view.options.local;
  }

  get #tree() {
    return this.#view.tree;
  }

  dispose() {
    this.#controller.abort();
    this.#endDrag();
  }

  /** 화면에 있던 행의 키를 버린다. */
  forget() {
    this.#held = [];
    this.#endDrag();
  }

  isMoving(key) {
    return this.#moving.has(key);
  }

  parentOf(key) {
    return this.#parentOf(key);
  }

  get held() {
    return this.#held;
  }

  // ── 관계 ─────────────────────────────────────────────────────

  #parentOf = (key) => (key === null ? null : this.#view.source.parentOf?.(key) ?? this.#tree.node(key)?.parent ?? null);

  /** 브라우저 처리는 거른 행까지 알고, 서버 처리는 받은 행만 안다. */
  #childrenOf = (parent) => (this.#local ? this.#view.source.childrenOf(parent) : this.#tree.siblings(parent));

  /** 바로 앞의 형제. 맨 앞이면 null, 모르면 undefined다. */
  #before = (key) => {
    const siblings = this.#childrenOf(this.#parentOf(key));
    const at = siblings.indexOf(key);
    // 서버가 열로 정렬해 준 순서는 되돌릴 순서가 아니다.
    if (!this.#local && !this.ordered) return undefined;
    if (at > 0) return siblings[at - 1];
    return this.#local || this.#tree.node(key)?.at === 0 ? null : undefined;
  };

  /** 함께 옮기지 않는 바로 뒤의 형제. 모르면 undefined다. */
  #after = (key, keys) => {
    if (!this.#local && !this.ordered) return undefined;
    const siblings = this.#childrenOf(this.#parentOf(key));
    const at = siblings.indexOf(key);
    return at < 0 ? undefined : siblings.slice(at + 1).find((name) => !keys.includes(name));
  };

  /** 제자리로 돌리는 이동. 서버가 부모만 바꾸면 순서는 그대로이므로 되돌릴 때도 부모만 적는다. */
  #back(list, spot) {
    if (!this.#local && spot.place === null) return list.map((key) => ({ key, parent: this.#parentOf(key), place: null, near: null }));
    return wayBack(list, { parentOf: this.#parentOf, before: this.#before, after: this.#after });
  }

  /** 열로 정렬한 동안에는 놓은 순서가 보이지 않으므로 부모만 바꾼다. */
  get ordered() {
    const { sort } = this.#view.options.tree;
    return this.#option.reorder && !Array.isArray(sort) && (sort === "given" || this.#view.snapshot.query.sort.length === 0);
  }

  nameOf(key) {
    const { access, columnsByKey, rows, source } = this.#view;
    const row = rows.rowOf(key) ?? source.rowOf?.(key);
    const column = columnsByKey.get(this.#tree.column);
    if (!row || !column || access.masked(key, column.key)) return key;
    return this.#view.format(column, row[column.key], row) || key;
  }

  #label(keys) {
    const { t } = this.#view;
    return keys.length === 1 ? this.nameOf(keys[0]) : t("moveMany", { name: this.nameOf(keys[0]), count: keys.length - 1 });
  }

  #spotText({ parent, place, near }) {
    const { t } = this.#view;
    const under = parent === null ? t("moveTop") : t("moveInto", { name: this.nameOf(parent) });
    return near ? `${under} · ${t(place === "before" ? "moveBefore" : "moveAfter", { name: this.nameOf(near) })}` : under;
  }

  // ── 판정 ─────────────────────────────────────────────────────

  mayMove(key) {
    return this.#view.rows.has(key) && this.#isFree(key);
  }

  /** 화면에 받지 않은 행도 아는 만큼 확인한다. */
  #isFree(key) {
    const { access, edits, rows, options, source } = this.#view;
    return options.interaction !== "readonly" && !access.blocks("move") && access.allows("move", { key, row: rows.rowOf(key) ?? source.rowOf?.(key) })
      && !edits?.isNew(key) && !edits?.isDeleted(key) && !edits?.isBusy(key);
  }

  /** 옮길 수 없으면 까닭을 돌려준다. 그대로인 이동이면 빈 글자다. 옮길 수 있으면 null이다. */
  why(keys, spot) {
    const { t, edits, options, source, rows } = this.#view;
    const { parent, place, near } = spot;
    if (this.#moving.size > 0) return t("moveBusy");
    if (this.#option.save && edits?.offline) return t("error.NETWORK_ERROR");
    if (keys.length === 0 || !keys.every((key) => this.mayMove(key))) return t("moveDenied");
    const away = [parent, near].filter((key) => key !== null);
    if (away.some((key) => edits?.isNew(key) || edits?.isDeleted(key))) return t("moveNew");
    // 자기나 자기의 하위 행을 부모로 삼으면 그 가지가 끊어진다.
    if (isUnder(parent, new Set(keys), this.#parentOf)) return t("moveInside");
    if (this.#local && away.some((key) => !source.rowOf(key))) return t("moveGone");
    if (near !== null && (this.#local || this.#tree.node(near) !== undefined) && this.#parentOf(near) !== parent) return t("moveGone");
    const turned = keys.some((key) => this.#parentOf(key) !== parent);
    if (turned && !this.#option.into) return t("moveParentFixed");
    const { maxDepth } = options.tree;
    const depth = parent === null ? 0 : this.#tree.node(parent)?.depth ?? 0;
    if (turned && parent !== null && maxDepth !== null && depth + 1 >= maxDepth) return t("moveDeep", { depth: maxDepth });
    if (isSame(chain(keys, spot), { parentOf: this.#parentOf, childrenOf: this.#childrenOf })) return "";
    if (turned && source.clashes?.(keys, parent)) return t("moveSame");
    const { can } = this.#option;
    if (!can) return null;
    try {
      const copy = (key) => { const row = key === null ? undefined : rows.rowOf(key) ?? source.rowOf?.(key); return row ? { ...row } : null; };
      const answer = can({ keys: [...keys], rows: keys.map(copy), parent, parentRow: copy(parent), place, near });
      return answer === true ? null : typeof answer === "string" && answer !== "" ? answer : t("moveDenied");
    } catch (error) {
      this.#view.handlerFailed(error);
      return t("moveDenied");
    }
  }

  /** 화면의 순서로 놓고, 함께 고른 상위 행을 따라가는 행은 뺀다. */
  #list(keys) {
    const { rows } = this.#view;
    return topmost(keys, this.#parentOf).sort((one, other) => rows.locate(one) - rows.locate(other));
  }

  #settle({ parent = null, place = "last", near = null }, list) {
    if (!this.#option.reorder) return { parent, place: null, near: null };
    return anchor({ parent, place, near: ["before", "after"].includes(place) ? near : null }, list, this.#childrenOf(parent));
  }

  /** 지금 옮길 수 있는지 */
  accepts(keys, spot) {
    if (spot === null) return false;
    const list = this.#list(keys);
    return this.why(list, this.#settle(spot, list)) === null;
  }

  // ── 옮기기 ───────────────────────────────────────────────────

  async move(keys, wanted, source = "user") {
    const view = this.#view;
    const list = this.#list(keys);
    const spot = this.#settle(wanted, list);
    const refused = () => {
      const reason = this.why(list, spot);
      if (reason === null) return false;
      if (reason !== "") {
        view.say(reason);
        view.audit.record("move", "denied", { source, count: list.length, targets: list.map((key) => ({ key })) });
      }
      return true;
    };
    if (refused()) return false;
    const turned = list.some((key) => this.#parentOf(key) !== spot.parent);
    const { confirm } = this.#option;
    if (source !== "api" && (confirm === true || (confirm === "parent" && turned))) {
      const text = turned
        ? view.t("moveAskParent", { rows: this.#label(list), from: this.#spotText({ parent: this.#parentOf(list[0]) }), to: this.#spotText(spot) })
        : view.t("moveAsk", { rows: this.#label(list), to: this.#spotText(spot) });
      const yes = await confirmDialog(view, { title: view.t("moveTitle"), text, yes: view.t("moveYes") });
      // 묻는 사이 다른 사람이 옮겼거나 권한이 바뀌었을 수 있다.
      if (!yes || view.disposed || refused()) return false;
    }
    const to = chain(list, spot);
    // 앱의 답을 기다리는 사이 권한이나 자리가 바뀌었을 수 있다.
    const moved = await this.#send(to, () => (refused() ? null : this.#back(list, spot)), { action: "move", source });
    if (!moved) return false;
    // 되돌릴 순서를 모르는데 되돌린 것처럼 보이면 안 된다.
    const undo = spot.place === null || moved.back.every(({ place }) => place !== null);
    if (undo) view.edits.history.push({ action: "move", moved });
    this.#held = [];
    view.batch.tell(view.t("moveDone", { rows: this.#label(list), to: this.#spotText({ ...spot, near: null }) }), undo ? undefined : { undo: false });
    return true;
  }

  /** 되돌리거나 다시 할 수 없는 까닭. 할 수 있으면 null이다. */
  #whyNot({ to, back }) {
    const { source } = this.#view;
    if (this.#moving.size > 0) return "moveBusy";
    const known = (key) => (this.#local ? Boolean(source.rowOf(key)) : this.#tree.node(key) !== undefined);
    if (back.some(({ key, parent }) => (known(key) ? this.#parentOf(key) !== parent : this.#local))) return "moveChanged";
    // 돌아갈 부모가 없어졌거나 그사이 이 행의 아래로 들어왔으면 가지가 끊어진다.
    const parents = new Map();
    const parentOf = (key) => (parents.has(key) ? parents.get(key) : this.#parentOf(key));
    for (const { key, parent } of to) {
      if ((this.#local && parent !== null && !known(parent)) || isUnder(parent, new Set([key]), parentOf)) return "moveChanged";
      parents.set(key, parent);
    }
    return to.every(({ key }) => this.#isFree(key)) ? null : "moveDenied";
  }

  /** 되돌리거나 다시 한다. 그사이 다른 곳으로 옮긴 행이 있으면 하지 않는다. 새로 되돌릴 때 쓸 이동을 돌려준다. 나중에도 할 수 없으면 false, 지금만 못 했으면 null이다. */
  async replay(plan, action, source) {
    let stale = false;
    const refused = () => {
      const reason = this.#whyNot(plan);
      if (reason !== null) this.#view.say(this.#view.t(reason));
      stale = reason === "moveChanged";
      return reason !== null;
    };
    if (refused()) return stale ? false : null;
    const done = await this.#send(plan.to, () => (refused() ? null : plan.back), { action, source });
    return done === null && stale ? false : done;
  }

  /** 물어보고 저장한 뒤 화면에 옮긴다. `check`는 앱이 승인한 뒤에 다시 확인하고 되돌릴 이동을 준다. 하지 못했으면 null이다. */
  #send(to, check, { action, source }) {
    const detail = { source, action, keys: to.map(({ key }) => key), moves: to.map((move) => ({ ...move })) };
    return new Promise((resolve) => {
      const stop = () => resolve(null);
      const run = () => {
        const back = check();
        if (back === null) stop();
        else this.#save({ to, back }, detail).then(resolve, stop);
      };
      this.#view.events.guard("beforeMove", detail, run, { stop, dropped: stop });
    });
  }

  async #save({ to, back }, detail) {
    const view = this.#view;
    const { save } = this.#option;
    const { signal } = this.#controller;
    const targets = detail.keys.map((key) => ({ key }));
    const done = (result, more = {}) => view.audit.record("move", result, { source: detail.source, scope: detail.action, count: to.length, targets, ...more });
    let undo = back;
    if (save) {
      for (const key of detail.keys) this.#moving.add(key);
      this.#paintMoving();
      let failure = null;
      try {
        const answer = await save({ moves: detail.moves.map((move) => ({ ...move })), keys: [...detail.keys], action: detail.action }, { signal });
        if (answer?.refused) failure = { text: String(answer.refused) };
        else if (Array.isArray(answer?.undo) && answer.undo.every(isRelocation)) undo = answer.undo.map(({ key, parent, place = null, near = null }) => ({ key, parent, place, near }));
      } catch (error) {
        const code = codeOf(error);
        failure = { code, requestId: error?.requestId, text: view.t("moveFailed", { reason: view.t(`error.${code}`) }) };
      }
      if (signal.aborted) return null;
      this.#moving.clear();
      this.#paintMoving();
      if (failure) {
        done(failure.code === "ACCESS_DENIED" ? "denied" : "failed", { code: failure.code });
        if (failure.code === "SESSION_EXPIRED") view.loseAccess(failure.code, failure.requestId);
        else {
          view.say(failure.text);
          if (failure.code) view.report(failure.code, failure.requestId);
        }
        return null;
      }
    }
    const { key: current, column } = view.cells.place;
    const lead = detail.keys.includes(current) ? current : detail.keys[0];
    // 옮긴 가지는 펼친 그대로 두고, 옮긴 곳이 보이도록 새 부모를 펼친다.
    this.#tree.carry(to);
    view.source.move?.(to);
    await view.refreshQuietly();
    if (signal.aborted) return { to, back: undo };
    const row = view.rows.locate(lead);
    if (row >= 0) view.cells.focus({ row, column: Math.max(view.columns.visible.indexOf(column ?? this.#tree.column), 0) });
    done("done");
    view.events.emit("move", detail);
    return { to, back: undo };
  }

  #paintMoving() {
    for (const [, { key, element }] of this.#view.rows.drawn()) element.classList.toggle("omgr-row-moving", this.#moving.has(key));
  }

  // ── 명령 ─────────────────────────────────────────────────────

  /** 형제 사이에서 한 칸 옮길 자리. `step`은 -1이나 1이다. */
  stepSpot(keys, step) {
    const list = this.#list(keys);
    if (!this.ordered || list.length === 0) return null;
    const parent = this.#parentOf(list[0]);
    const siblings = this.#tree.siblings(parent);
    const places = list.map((key) => siblings.indexOf(key));
    if (places.includes(-1)) return null;
    const near = siblings[step < 0 ? Math.min(...places) - 1 : Math.max(...places) + 1];
    return near === undefined ? null : { parent, place: step < 0 ? "before" : "after", near };
  }

  /** 바로 위 형제의 하위 행이 되는 자리 */
  indentSpot(keys) {
    const list = this.#list(keys);
    if (list.length === 0) return null;
    const siblings = this.#tree.siblings(this.#parentOf(list[0]));
    const parent = siblings.slice(0, Math.max(siblings.indexOf(list[0]), 0)).findLast((key) => !list.includes(key));
    return parent === undefined ? null : { parent, place: "last" };
  }

  /** 부모의 바로 다음 형제가 되는 자리 */
  outdentSpot(keys) {
    const [first] = this.#list(keys);
    const parent = first === undefined ? null : this.#parentOf(first);
    return parent === null ? null : { parent: this.#parentOf(parent), place: "after", near: parent };
  }

  /** 옮길 행을 집어 둔다. 놓을 자리는 다른 행에서 고른다. */
  hold(keys) {
    this.#held = this.#list(keys);
    this.#view.say(this.#view.t("moveHeld", { rows: this.#label(this.#held) }));
  }

  // ── 끌기 ─────────────────────────────────────────────────────

  /** 계층 열의 왼쪽에 놓는 손잡이. 키보드로는 명령을 쓰므로 읽지 않는다. */
  grip(key) {
    const stop = (event) => { event.stopPropagation(); event.preventDefault(); };
    const made = h("span", { className: "omgr-grip", "aria-hidden": "true", title: this.#view.t("moveGrip"), on: { pointerdown: (event) => this.#press(event, key), mousedown: stop, click: stop } });
    made.dataset.key = key;
    return made;
  }

  #press(event, key) {
    if (event.button !== 0 || this.#drag) return;
    event.stopPropagation();
    const view = this.#view;
    const picked = view.pickedRows;
    const many = picked.includes(key);
    if (many && view.snapshot.selectedCount > picked.length) {
      view.say(view.t("moveUnloaded"));
      return;
    }
    // 터치에서는 처음 누른 요소가 포인터를 붙잡으므로 문서에서 듣는다.
    if (event.target.hasPointerCapture?.(event.pointerId)) event.target.releasePointerCapture(event.pointerId);
    this.#drag = { id: event.pointerId, keys: this.#list(many ? picked : [key]), x: event.clientX, y: event.clientY, from: { x: event.clientX, y: event.clientY }, moved: false, spot: null, reason: null, over: null, timer: null, frame: null };
    document.addEventListener("pointermove", this.#onMove);
    document.addEventListener("pointerup", this.#onDrop);
    document.addEventListener("pointercancel", this.#endDrag);
    document.addEventListener("keydown", this.#onKey, true);
  }

  #onMove = (event) => {
    const drag = this.#drag;
    if (event.pointerId !== drag.id) return;
    Object.assign(drag, { x: event.clientX, y: event.clientY });
    if (!drag.moved && Math.hypot(drag.x - drag.from.x, drag.y - drag.from.y) <= DRAG_DISTANCE) return;
    if (!drag.moved) {
      drag.moved = true;
      this.#view.host.append(this.#line, this.#chip);
      this.#view.host.classList.add("omgr-dragging-row");
      setText(this.#chip.firstElementChild, this.#label(drag.keys));
      drag.frame = requestAnimationFrame(this.#glide);
    }
    this.#aim();
  };

  /** 포인터가 가리키는 자리. 행 위가 아니면 null이다. */
  #spotAt(x, y) {
    const view = this.#view;
    const under = document.elementFromPoint(x, y);
    const scroll = under?.closest(".omgr-scroll");
    if (!scroll || !view.host.contains(scroll) || isInner(view.host, under)) return null;
    const key = view.rows.keyAt(view.rows.numberAt(under));
    const node = key === undefined ? undefined : this.#tree.node(key);
    if (!node) {
      // 마지막 행의 아래에 놓으면 최상위의 맨 뒤다.
      const last = [...scroll.querySelectorAll("tbody tr")].at(-1)?.getBoundingClientRect();
      return last && y > last.bottom && under.closest("tr") === null ? { spot: { parent: null, place: this.ordered ? "last" : null, near: null }, scroll, box: last, edge: "bottom", depth: 0 } : null;
    }
    const line = under.closest("tr");
    const box = line.getBoundingClientRect();
    const at = (y - box.top) / box.height;
    const { into } = this.#option;
    const parent = this.#parentOf(key);
    const inside = { spot: { parent: key, place: this.ordered ? "last" : null, near: null }, key, scroll, box, edge: null, depth: node.depth + 1 };
    if (!this.ordered) return inside;
    const rim = into ? RIM : 0.5;
    if (at < rim) return { spot: { parent, place: "before", near: key }, key, scroll, box, edge: "top", depth: node.depth };
    if (at <= 1 - rim) return inside;
    // 펼친 행의 바로 아래는 그 행의 첫 하위 행이다.
    if (node.open === true && this.#tree.siblings(key).length > 0 && into) return { ...inside, spot: { parent: key, place: "first", near: null }, edge: "bottom" };
    // 마지막 하위 행에서 줄의 시작 쪽으로 옮기면 한 단계씩 바깥이다.
    let [name, above, { depth }] = [key, parent, node];
    const cell = line.querySelector(".omgr-tree-cell");
    const { start, indent } = this.#measure(cell, node.depth);
    // 줄이 시작하는 쪽에서 잰 자리다. RTL에서는 오른쪽에서 왼쪽으로 커진다.
    const along = view.rtl ? -x : x;
    while (into && above !== null && this.#tree.siblings(above).at(-1) === name && along < start + (depth - 0.5) * indent - GRIP) [name, above, depth] = [above, this.#parentOf(above), depth - 1];
    return { spot: { parent: above, place: "after", near: name }, key, scroll, box, edge: "bottom", depth };
  }

  /** 단계 0의 글자가 시작하는 자리와 한 단계의 너비 */
  #measure(cell, depth) {
    if (!cell) return { start: 0, indent: 0 };
    const style = getComputedStyle(cell);
    const indent = Number.parseFloat(style.getPropertyValue("--omgr-indent")) || 18;
    const { left, right } = cell.getBoundingClientRect();
    const pad = Number.parseFloat(style.paddingInlineStart) - depth * indent;
    return { start: this.#view.rtl ? -right + pad : left + pad, indent };
  }

  #aim() {
    const drag = this.#drag;
    const found = this.#spotAt(drag.x, drag.y);
    drag.spot = found?.spot ?? null;
    drag.reason = found ? this.why(drag.keys, this.#settle(found.spot, drag.keys)) : "";
    this.#paint(found);
    const over = found && found.edge === null ? found.key : null;
    if (over !== drag.over) {
      clearTimeout(drag.timer);
      drag.over = over;
      if (over !== null && this.#tree.node(over)?.open === false) drag.timer = setTimeout(async () => {
        await this.#tree.expand(over);
        if (this.#drag === drag) this.#aim();
      }, UNFOLD);
    }
  }

  #paint(found) {
    const drag = this.#drag;
    const good = found !== null && drag.reason === null;
    const { host } = this.#view;
    host.classList.toggle("omgr-drop-refused", !good);
    const chip = this.#chip;
    chip.hidden = false;
    chip.style.left = `${Math.min(drag.x + 14, innerWidth - 40)}px`;
    chip.style.top = `${drag.y + 14}px`;
    chip.classList.toggle("omgr-refused", !good);
    setText(chip.lastElementChild, good ? this.#spotText(found.spot) : drag.reason || "");
    chip.lastElementChild.hidden = !good && !drag.reason;
    this.#line.hidden = !good;
    if (!good) return;
    const { box, edge, depth, scroll } = found;
    const frame = scroll.getBoundingClientRect();
    const [left, right] = [Math.max(box.left, frame.left), Math.min(box.right, frame.right)];
    const cell = [...scroll.querySelectorAll(".omgr-tree-cell")].at(0);
    const { start, indent } = cell ? this.#measure(cell, Number(cell.style.getPropertyValue("--omgr-depth"))) : { start: left, indent: 0 };
    const from = edge === null ? left : Math.max(Math.min(start + depth * indent, right - 24), left);
    this.#line.classList.toggle("omgr-move-into", edge === null);
    Object.assign(this.#line.style, {
      left: `${from}px`, width: `${right - from}px`,
      top: `${edge === null ? box.top : (edge === "top" ? box.top : box.bottom) - 1}px`, height: edge === null ? `${box.height}px` : "2px",
    });
  }

  /** 끝에 가까이 가면 스크롤한다. */
  #glide = () => {
    const drag = this.#drag;
    if (!drag) return;
    drag.frame = requestAnimationFrame(this.#glide);
    const { size, host } = this.#view;
    const under = document.elementFromPoint(drag.x, drag.y);
    const scroll = (under && !isInner(host, under) && under.closest(".omgr-scroll")) || this.#view.scroll;
    const box = size.inner && host.contains(scroll) ? scroll.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    const step = drag.y < box.top + EDGE ? -STRIDE : drag.y > box.bottom - EDGE ? STRIDE : 0;
    if (step === 0) return;
    const target = size.inner ? scroll : document.scrollingElement;
    const before = target.scrollTop;
    target.scrollTop += step;
    if (target.scrollTop !== before) this.#aim();
  };

  #onDrop = (event) => {
    const drag = this.#drag;
    if (event.pointerId !== drag.id) return;
    this.#endDrag();
    if (!drag.moved || drag.spot === null) return;
    if (drag.reason === null) this.move(drag.keys, drag.spot);
    else if (drag.reason !== "") this.#view.say(drag.reason);
  };

  #onKey = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.#endDrag();
  };

  #endDrag = (event) => {
    const drag = this.#drag;
    if (!drag || (event && event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    clearTimeout(drag.timer);
    cancelAnimationFrame(drag.frame);
    this.#drag = null;
    this.#line.remove();
    this.#chip.remove();
    this.#view.host.classList.remove("omgr-dragging-row", "omgr-drop-refused");
    document.removeEventListener("pointermove", this.#onMove);
    document.removeEventListener("pointerup", this.#onDrop);
    document.removeEventListener("pointercancel", this.#endDrag);
    document.removeEventListener("keydown", this.#onKey, true);
  };
}
