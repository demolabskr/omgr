// 표의 자료를 클립보드로 옮기는 길. 단축키, 메뉴와 브라우저의 복사가 모두 여기를 지나 같은 권한, 확인과 기록을 거친다.
// 표 전체를 알지 않고 만들 때 받은 함수만 쓴다. 나눈 표에서는 지금 영역이 바뀌므로 자리는 그때마다 묻는다.

import { TARGET_LIMIT } from "./audit.js";
import { COPY_LIMIT, readSelection, toHtml, toTsv } from "./copy.js";
import { isInner } from "./detail-grid.js";

const TEXT_FIELD = "input:not([type=checkbox]):not([type=radio]), textarea";

export class GridClipboard {
  #grid;
  /** 복사할 때의 선택지. 셀 복사 명령을 실행하는 동안에만 있다. */
  #asked = null;
  /** 클립보드에 넣을 글자. 주소나 입력한 글자를 복사하는 동안에만 있다. */
  #plain = null;
  /** 이 표에서 마지막으로 복사한 `{ mark, text, cells }`. 붙여 넣는 것에 같은 표시가 있으면 화면의 글자 대신 원래 값을 쓴다. */
  #original = null;

  /**
   * `grid`가 주는 것:
   * - `host`, `place()` → 지금 영역의 `{ table, scroll, rows }`, `boxes()` → 행의 값을 보이는 다른 화면 `{ body, mayCopy(), fields }`. `fields`면 그 안의 입력란도 살핀다.
   * - `may()` → 지금 복사할 수 있는지, `limited()` → 행은 보이지만 복사만 막았는지, `rule(name)` → 그 길의 `{ allowed, max }`
   * - `access` → `blocks`, `varies`, `allows`. `cells` → `refocus`, `take(선택지)`, 복사할 셀에 초점이 있는지 `holds(요소)`, 붙여 넣을 셀에 있는지 `takesPaste(요소)`
   * - `guard(source, run, 선택지)` → 앱의 확인을 거친다. `settle(source)` → 미룬 계산을 마친다. `paste(자료)` → 붙여 넣는다.
   * - `tell(문구, 값)` → 표 위에 알린다. `say(문구)` → 낭독기에 알린다. `refused()`, `emit(내용)`, `record(결과, 내용)`
   */
  constructor(grid) {
    this.#grid = grid;
    // 단축키, 메뉴와 브라우저 명령을 모두 잡으려고 document에서 듣고, 이 표와 겹치는 선택만 다룬다.
    document.addEventListener("copy", this.#onCopy);
    document.addEventListener("cut", this.#onCopy);
    document.addEventListener("paste", this.#onPaste);
  }

  dispose() {
    document.removeEventListener("copy", this.#onCopy);
    document.removeEventListener("cut", this.#onCopy);
    document.removeEventListener("paste", this.#onPaste);
    this.#original = null;
  }

  /** 마지막으로 복사한 원래 내용. `mark`를 주면 그 표시가 있는 것만 돌려준다. 없으면 null이다. */
  original(mark = undefined) {
    return mark === undefined || this.#original?.mark === mark ? this.#original : null;
  }

  // ── 명령 ─────────────────────────────────────────────────────

  /**
   * 고른 셀을 복사하고 복사했는지 돌려준다. 보안 연결이 아니어도 쓸 수 있도록 브라우저의 복사 이벤트로 넣는다.
   * `whole`이면 복사할 수 없는 셀이 섞였을 때 하나도 복사하지 않는다.
   */
  copyCells({ titles = false, whole = false, source = "user" } = {}) {
    document.getSelection()?.removeAllRanges();
    this.#grid.cells.refocus();
    const asked = { titles, whole, source, done: false };
    this.#asked = asked;
    try {
      document.execCommand("copy");
    } finally {
      this.#asked = null;
    }
    return asked.done;
  }

  /** 행의 주소를 복사한다. 셀을 복사할 때와 같은 확인을 거친다. */
  copyText(text, source = "user", key = null) {
    this.#grid.guard(source, () => {
      if (!this.#grid.may() || !this.#put(text, "linkCopied")) return;
      this.#grid.emit({ source, count: 1 });
      this.#grid.record("done", { source, count: 1, scope: "link", targets: key === null ? [] : [{ key }] });
    });
  }

  /** 사용자가 넣은 글자를 돌려준다. 표의 자료가 아니므로 복사 권한을 묻지 않는다. */
  copyPlain(text) {
    this.#put(text, "editCopied");
  }

  /** 글자를 넣고 넣었는지 돌려준다. `said`는 넣었을 때 알릴 문구다. */
  #put(text, said) {
    this.#plain = text;
    let copied = false;
    try {
      document.execCommand("copy");
    } finally {
      copied = this.#plain === null;
      this.#plain = null;
    }
    this.#grid.say(copied ? said : "copyFailed");
    return copied;
  }

  // ── 막기 ─────────────────────────────────────────────────────

  #refuse(event) {
    event.preventDefault();
    if (!this.#grid.limited()) return;
    if (event.type !== "dragstart") this.#grid.record("denied", { count: 0 });
    this.#grid.tell("copyLimited");
  }

  refuseDrag(event) {
    const grid = this.#grid;
    const { target } = event;
    const rule = grid.rule("drag");
    if (!grid.may()) this.#refuse(event);
    else if (!rule.allowed || (rule.max !== Infinity && (readSelection(document.getSelection(), grid.place().table)?.count ?? 1) > rule.max)) event.preventDefault();
    else if (grid.boxes().some((box) => box.body.contains(target) && !box.mayCopy())) event.preventDefault();
    // 원문을 보이는 셀과 복사를 막은 셀은 글자를 끌어서도 가져가지 못한다.
    else if (target instanceof Node && (target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement)?.closest(".omgr-no-copy, .omgr-revealed")) event.preventDefault();
  }

  /** 행이나 열의 권한으로 막은 복사 */
  #block(event) {
    event.preventDefault();
    if (event.type === "copy") this.#copied({ count: 0, blocked: 1, targets: [] }, "user");
  }

  /** 셀 일부를 뺀 복사의 결과를 알리고 기록한다. */
  #copied({ count, blocked, targets }, source) {
    if (blocked > 0) this.#grid.tell(count > 0 ? "copyPartial" : "copyBlocked", { count: blocked });
    if (count > 0) this.#grid.emit({ source, count });
    this.#grid.record(count === 0 ? "denied" : blocked > 0 ? "partial" : "done", { source, count, targets });
  }

  // ── 넣기 ─────────────────────────────────────────────────────

  /** 브라우저가 하는 복사를 그대로 둘지 정한다. */
  #allowNative(event, count = 1, targets = []) {
    const stop = () => event.preventDefault();
    if (!this.#grid.may()) this.#refuse(event);
    else if (event.type === "copy") {
      this.#grid.guard(undefined, () => {
        // 확인하는 처리기가 권한을 바꿨을 수 있다.
        if (this.#grid.may()) this.#copied({ count, blocked: 0, targets }, "user");
        else stop();
      }, { stop });
    }
  }

  /** `take()`는 `{ count, blocked, targets, plain, html }`이나 넣지 못한 까닭이 든 `{ count, reason }`을 돌려준다. */
  #write(event, take, source = "user") {
    event.preventDefault();
    this.#grid.guard(source, () => {
      if (!this.#grid.may()) return;
      const taken = take();
      const { count, blocked, reason = null } = taken;
      if (reason !== null) {
        this.#grid.tell(reason, { limit: this.#most });
        if (reason === "copyTooMany") this.#grid.record("denied", { source, count, code: "EXPORT_LIMIT" });
        return;
      }
      if (count > 0) {
        event.clipboardData.setData("text/plain", taken.plain);
        event.clipboardData.setData("text/html", taken.html);
      }
      if (this.#asked) this.#asked.done = count > 0;
      if (count + blocked > 0) this.#copied(taken, source);
    });
  }

  get #most() {
    return Math.min(COPY_LIMIT, this.#grid.rule("copy").max);
  }

  /** 표에서 고른 셀 */
  #takeCells() {
    const { titles, whole } = this.#asked ?? {};
    const taken = this.#grid.cells.take({ titles, whole, max: this.#most });
    this.#original = taken.original ?? null;
    return taken;
  }

  /** 브라우저의 선택에 든 셀. `refused`는 복사할 수 없는 셀의 요소다. */
  #takeDrawn(picked, refused, targets) {
    const { rows } = this.#grid.place();
    const lines = picked.rows.map((row) => row.map((cell) => (cell && !refused.has(cell)
      ? { text: rows.textOf(cell), numeric: rows.isNumeric(cell) } : { text: "", numeric: false })));
    return { count: picked.count - refused.size, blocked: refused.size, targets, plain: toTsv(lines), html: toHtml(lines) };
  }

  // ── 이벤트 ───────────────────────────────────────────────────

  /** 표의 셀에 초점을 두고 붙여넣었다. */
  #onPaste = (event) => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const { host, cells, paste } = this.#grid;
    const active = host.getRootNode().activeElement;
    if (!host.contains(active) || !cells.takesPaste(active)) return;
    event.preventDefault();
    paste({ text: event.clipboardData.getData("text/plain"), html: event.clipboardData.getData("text/html") });
  };

  #onCopy = (event) => {
    const grid = this.#grid;
    const { access, host } = grid;
    if (isInner(host, event.target)) return;
    if (this.#plain !== null && event.type === "copy" && event.clipboardData) {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.clipboardData.setData("text/plain", this.#plain);
      this.#plain = null;
      return;
    }
    const refuseCommand = () => {
      event.preventDefault();
      if (event.type === "copy") grid.refused();
      grid.tell("copyLimited");
    };
    const { allowed: open, max } = grid.rule("copy");
    const may = grid.may();
    const commandBlocked = !open || (!this.#asked && access.blocks("copy"));
    const { table, scroll, rows } = grid.place();
    const boxes = grid.boxes();
    if (event.target instanceof Element && event.target.matches(TEXT_FIELD)) {
      // 앱이 행의 값을 입력란에 담아 보여도 같은 권한과 확인을 거친다.
      const box = boxes.find(({ body, fields }) => fields && body.contains(event.target));
      if (!box && !rows.contains(event.target)) return;
      if (commandBlocked && may) {
        refuseCommand();
        return;
      }
      const at = box ? null : rows.addressOf(event.target.closest("td"));
      const allowed = box ? box.mayCopy() : !at?.key || access.allows("copy", at);
      if (allowed || !may) this.#allowNative(event);
      else this.#block(event);
      return;
    }
    const selection = document.getSelection();
    const picked = readSelection(selection, table);
    if (!picked && !grid.cells.holds(host.getRootNode().activeElement)) {
      const box = selection && !selection.isCollapsed ? boxes.find(({ body }) => selection.containsNode(body, true)) : undefined;
      if (box) {
        // 상세 패널의 값도 표의 값과 같은 권한과 확인을 거친다.
        if (commandBlocked && may) refuseCommand();
        else if (!may || box.mayCopy()) this.#allowNative(event);
        else this.#block(event);
        return;
      }
      // 선택 자체를 막았으므로 표에 초점을 두고 복사하면 이유만 알린다.
      if (grid.limited() && event.target instanceof Node && scroll.contains(event.target)) this.#refuse(event);
      return;
    }
    if (!may) {
      this.#refuse(event);
      return;
    }
    if (commandBlocked) {
      refuseCommand();
      return;
    }
    if (event.type !== "copy" || !event.clipboardData) return;
    grid.settle(this.#asked?.source);
    if (!picked) {
      this.#write(event, () => this.#takeCells(), this.#asked?.source);
      return;
    }
    if (picked.count > max) {
      event.preventDefault();
      grid.tell("copyTooMany", { limit: max });
      grid.record("denied", { count: picked.count, code: "EXPORT_LIMIT" });
      return;
    }
    const cells = picked.rows.flat().filter(Boolean).map((cell) => ({ cell, at: rows.addressOf(cell) }));
    const limited = access.varies("copy");
    const refused = new Set(cells.filter(({ at }) => limited && at && !access.allows("copy", at)).map(({ cell }) => cell));
    const targets = cells.filter(({ cell, at }) => at?.key && !refused.has(cell)).slice(0, TARGET_LIMIT).map(({ at }) => at);
    // 원문을 보이는 셀은 브라우저에 맡기지 않고 가린 글자로 옮긴다.
    const own = refused.size > 0 || cells.some(({ cell }) => cell.classList.contains("omgr-revealed"));
    // 글자 모양은 브라우저가 가장 잘 옮긴다. 확인만 거친다.
    if (!own && (picked.outside || picked.count < 2)) this.#allowNative(event, picked.count, targets);
    else this.#write(event, () => this.#takeDrawn(picked, refused, targets));
  };
}
