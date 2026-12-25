// 인쇄하기 전에 범위, 열과 용지를 고르는 창. 고른 것은 표가 있는 동안 남는다.

import { approvalText } from "./approval.js";
import { codeOf, OmgrError, randomKey } from "./core.js";
import { button, h, mark, setText } from "./dom.js";
import { openDialog } from "./dialog.js";
import { CONTENTS, readSetup } from "./options-print.js";
import { MARGINS, PAPERS, SCALES, SMALL } from "./print-model.js";
import { matchColumns, PresetBar } from "./presets.js";
import { REASON_LIMIT } from "./reveal.js";

const COUNTS = { all: "exportAll", page: "exportPage", selected: "exportSelected", cells: "exportCells", everything: "exportEverything" };
const FIXED = [100, 75, 50];
const ZOOMS = [0.5, 0.75, 1, 1.5];
/** 고르기를 마치기를 기다리는 시간(ms) */
const SETTLE = 250;

export class PrintDialog {
  #view;
  #layer;
  #close = null;
  /** 고른 용지, 방향, 여백과 배율 */
  #setup = null;
  #presets = null;
  #scope = null;
  /** 뺀 열 */
  #without = new Set();
  #cells = null;
  #reason = "";
  #parts = {};
  #busy = false;
  /** 바꾼 설정으로 아직 다시 나누지 않았는지와 나누는 중인 일 */
  #owed = false;
  #relaying = null;
  /** 승인을 기다리는 동안 `{ by, check }` */
  #awaiting = null;
  /** 지금 실행. 창을 닫거나 다시 누르면 앞의 결과를 쓰지 않는다. */
  #turn = null;
  /** 배율을 잘못 적었는지 */
  #badScale = false;
  /** 막은 까닭의 코드 */
  #error = null;
  #plan = null;
  /** 미리보기로 만든 쪽. 보고 있지 않으면 null이다. */
  #made = null;
  /** 보는 크기. `"fit"`이면 자리의 너비에 맞춘다. 인쇄할 배율과는 상관없다. */
  #zoom = "fit";
  #later = null;
  #watch = null;
  /** 다시 나눌 때 쓸, 마지막으로 받은 것 */
  #base = null;

  constructor(view, layer) {
    this.#view = view;
    this.#layer = layer;
  }

  get isOpen() {
    return this.#close !== null;
  }

  open() {
    if (this.isOpen) return;
    const { options, cells, snapshot } = this.#view;
    if (this.#setup === null) {
      // 화면에서 숨긴 열은 앱이 정했을 때만 처음부터 고른다.
      this.#leaveOut(this.#layer.usual.map(({ key }) => key));
    }
    const { setup, scopes, maxRows } = options.printing;
    this.#setup ??= structuredClone(setup);
    this.#cells = cells.snapshot.count > 0 ? cells.spread() : null;
    this.#error = null;
    this.#badScale = false;
    // 고른 행이 있으면 그것을, 결과가 너무 많으면 지금 쪽을 먼저 권한다.
    const wanted = snapshot.selectedCount > 0 ? "selected" : (snapshot.matched ?? 0) > maxRows && scopes.includes("page") ? "page" : "all";
    this.#scope = scopes.includes(wanted) ? wanted : scopes[0];
    this.#presets = options.presets ? new PresetBar(this.#view, "print", {
      take: () => ({ settings: JSON.parse(JSON.stringify(this.#setup)), columns: { known: this.#layer.columns.map(({ key }) => key), chosen: this.#columns.map(({ key }) => key) } }),
      give: (preset) => this.#adopt(preset),
    }) : null;
    const content = this.#build();
    ({ close: this.#close } = openDialog(this.#view, { label: this.#view.t("command.print"), content, closed: () => {
      this.#close = null;
      this.#presets?.dispose();
      this.#presets = null;
      this.#parts = {};
      this.#turn?.abort();
      this.#turn = null;
      this.#busy = false;
      this.#leave();
    } }));
    this.#draw();
    this.#parts.go.focus();
    this.#presets?.load();
  }

  /** 이 열만 남긴다. */
  #leaveOut(keys) {
    const kept = new Set(keys);
    this.#without = new Set(this.#layer.columns.map(({ key }) => key).filter((key) => !kept.has(key)));
  }

  /** 프리셋이나, null이면 앱이 정한 처음 값을 쓴다. 화면의 열과 테마는 그대로다. */
  #adopt(preset) {
    const { printing } = this.#view.options;
    const usual = this.#layer.usual.map(({ key }) => key);
    let match = { columns: usual, lost: 0, added: 0 };
    if (preset) {
      try {
        this.#setup = readSetup(preset.settings, printing.setup, "");
      } catch (error) {
        throw new OmgrError("PRESET_INVALID", null, { cause: error });
      }
      match = matchColumns(preset.columns, this.#layer.columns.map(({ key }) => key), usual);
    } else this.#setup = structuredClone(printing.setup);
    this.#leaveOut(match.columns);
    this.#error = null;
    this.#badScale = false;
    const watching = this.#watch !== null;
    this.#leave();
    this.#scopeWas = null;
    const { root } = this.#parts;
    root.replaceWith(this.#build({ pick: false }));
    this.#presets.select.focus({ preventScroll: true });
    this.#draw();
    if (watching && this.#columns.length > 0) this.#look();
    return match;
  }

  close() {
    this.#close?.();
  }

  #build({ pick = true } = {}) {
    const { options, t } = this.#view;
    const { printing } = options;
    const group = randomKey();
    const radio = (name, value, text, checked, change) => {
      const input = h("input", { type: "radio", name: `omgr-print-${name}-${group}`, value, on: { change } });
      input.checked = checked;
      return h("label", { className: "omgr-choice" }, input, h("span", { text }));
    };
    const field = (name, control) => h("label", { className: "omgr-field" }, h("span", { text: t(name) }), control);
    const select = (choices, value, change) => {
      const control = h("select", { className: "omgr-input", on: { change: () => change(control.value) } }, ...choices.map(([name, text]) => h("option", { value: name, text })));
      control.value = value;
      return control;
    };
    const set = (change, what = "setup") => {
      this.#setup = { ...this.#setup, ...change };
      this.#changed(what);
    };
    const { chart } = this.#layer;

    const counts = this.#counts();
    const scopes = printing.scopes.map((name) => {
      const label = radio("scope", name, counts[name] === null ? t("exportAllOpen") : t(COUNTS[name], { count: counts[name] ?? 0 }), this.#scope === name, () => {
        this.#scope = name;
        this.#pickColumns();
        this.#changed();
      });
      label.firstChild.disabled = counts[name] === 0;
      return label;
    });
    this.#parts.boxes = this.#layer.columns.map(({ key, title }) => {
      const input = h("input", { type: "checkbox", value: key, on: { change: () => {
        if (input.checked) this.#without.delete(key);
        else this.#without.add(key);
        this.#changed();
      } } });
      return { key, input, label: h("label", { className: "omgr-choice" }, input, h("span", { text: title })) };
    });
    this.#parts.chosen = h("summary");

    const own = printing.setup;
    const { paper, orientation, scale } = this.#setup;
    const papers = Object.entries(PAPERS).map(([name, [width, height]]) => [name, `${name} (${width} × ${height}mm)`]);
    if (typeof own.paper !== "string") papers.unshift(["own", t("printOwnPaper", { width: own.paper.width, height: own.paper.height })]);
    const margins = Object.keys(MARGINS).map((name) => [name, t(`printMargin.${name}`)]);
    const margin = Object.keys(MARGINS).find((name) => Object.values(this.#setup.margins).every((size) => size === MARGINS[name])) ?? "own";
    if (!Object.values(MARGINS).some((size) => Object.values(own.margins).every((side) => side === size))) margins.unshift(["own", t("printMargin.own")]);
    const percent = h("input", {
      className: "omgr-input omgr-print-percent", type: "number", min: String(SCALES[0]), max: String(SCALES[1]), step: "5", "aria-label": t("printPercent"),
      on: { input: () => {
        const value = Number(percent.value);
        const good = percent.value !== "" && value >= SCALES[0] && value <= SCALES[1];
        mark(percent, "aria-invalid", !good);
        this.#badScale = !good;
        if (good) set({ scale: value });
        else this.#draw();
      } },
    });
    const fixed = typeof scale !== "number" ? scale : FIXED.includes(scale) ? String(scale) : "own";
    percent.value = typeof scale === "number" ? String(scale) : "100";
    percent.hidden = fixed !== "own";
    const scales = select([["width", t("printFitWidth")], ["page", t("printFitPage")], ...FIXED.map((value) => [String(value), `${value}%`]), ["own", t("printOwnScale")]], fixed, (value) => {
      percent.hidden = value !== "own";
      this.#badScale = false;
      mark(percent, "aria-invalid", false);
      if (value === "own" && !(Number(percent.value) >= SCALES[0] && Number(percent.value) <= SCALES[1])) percent.value = "100";
      set({ scale: value === "own" ? Number(percent.value) : FIXED.includes(Number(value)) ? Number(value) : value });
      if (value === "own") percent.focus();
    });

    const reason = h("input", { className: "omgr-input", type: "text", maxlength: String(REASON_LIMIT), autocomplete: "off", on: { input: () => { this.#reason = reason.value.trim(); this.#leave(); this.#draw(); } } });
    reason.value = this.#reason;
    const { reason: asks } = this.#layer.rule;
    reason.toggleAttribute("required", asks === "required");
    this.#parts.reason = reason;

    this.#parts.plan = h("p", { className: "omgr-print-plan" });
    this.#parts.warning = h("p", { className: "omgr-print-warning" });
    this.#parts.go = button(t("command.print"), () => this.#run(false), "omgr-button omgr-primary");
    this.#parts.check = button(t("approvalCheck"), () => this.#awaiting?.check());
    this.#parts.check.hidden = true;
    this.#parts.send = printing.send ? button(t("printSend"), () => this.#run(true)) : null;
    this.#parts.look = printing.preview ? button(t("printPreview"), () => { if (this.#watch) this.#leave(); else this.#look(); this.#draw(); }) : null;
    this.#parts.form = h("div", { className: "omgr-print-form omgr-wait" }, this.#presets?.element,
      h("fieldset", { className: "omgr-fieldset" }, h("legend", { text: t("exportScope") }), h("div", { className: "omgr-choices" }, ...scopes)),
      h("details", { className: "omgr-print-columns" }, this.#parts.chosen, h("div", { className: "omgr-choices" }, ...this.#parts.boxes.map(({ label }) => label))),
      h("div", { className: "omgr-print-setup" },
        field("printPaper", select(papers, typeof paper === "string" ? paper : "own", (name) => set({ paper: name === "own" ? own.paper : name }))),
        field("printDirection", select([["portrait", t("printPortrait")], ["landscape", t("printLandscape")]], orientation, (name) => set({ orientation: name }))),
        field("printMargins", select(margins, margin, (name) => set({ margins: name === "own" ? own.margins : readSetup({ margins: name }, this.#setup, "").margins }))),
        h("div", { className: "omgr-print-scale" }, field("printScale", scales), percent),
        chart && field("printContent", select(CONTENTS.map((name) => [name, t(`printContent.${name}`)]), this.#setup.content, (name) => set({ content: name }, "rows")))),
      this.#more(set, select),
      this.#bandFields(set, select),
      asks !== "none" && field(asks === "required" ? "printReason" : "printReasonOptional", reason));
    if (pick) this.#pickColumns();
    else for (const { key, input } of this.#parts.boxes) input.checked = !this.#without.has(key);
    this.#estimate();
    this.#parts.root = h("div", { className: "omgr-print" }, h("div", { className: "omgr-print-side" }, this.#parts.form,
      h("div", { role: "status" }, this.#parts.plan, this.#parts.warning),
      h("div", { className: "omgr-reason-actions" }, this.#parts.go, this.#parts.check, this.#parts.look, this.#parts.send, button(t("printCancel"), () => this.close()))), this.#pane());
    return this.#parts.root;
  }

  /** 합계와 모양 */
  #more(set, select) {
    const { group, options, formats, t } = this.#view;
    const box = (text, checked, change) => {
      const input = h("input", { type: "checkbox", on: { change: () => change(input.checked) } });
      input.checked = checked;
      return h("label", { className: "omgr-choice" }, input, h("span", { text: t(text) }));
    };
    const { folded, groupPages, theme, totals } = this.#setup;
    const total = (name) => (on) => set({ totals: { ...this.#setup.totals, [name]: on } });
    const look = (name) => (value) => set({ theme: { ...this.#setup.theme, [name]: value } });
    return h("details", { className: "omgr-print-more" }, h("summary", { text: t("printMore") }), h("div", { className: "omgr-choices" },
      options.aggregates && box("printTotalAll", totals.all, total("all")),
      options.aggregates && box("printTotalPage", totals.page, total("page")),
      group?.active && box("printGroupPages", groupPages, (on) => set({ groupPages: on })),
      group?.active && box("printFolded", folded, (on) => set({ folded: on })),
      box("printColor", theme.color, look("color")),
      box("printBackground", theme.background, look("background")),
      formats.length > 0 && box("printFormats", theme.formats, look("formats")),
      h("label", { className: "omgr-field" }, h("span", { text: t("printBorders") }), select(["all", "rows", "none"].map((name) => [name, t(`printBorder.${name}`)]), theme.borders, look("borders")))));
  }

  /** 머리글과 바닥글의 여섯 자리. 앱이 함수로 정한 자리는 그대로 둘 수 있다. */
  #bandFields(set, select) {
    const { options: { printing }, t } = this.#view;
    const choices = [["", "none"], ["{title}", "title"], ["{subtitle}", "subtitle"], ["{logo}", "logo"], ["{user}", "user"], ["{date} {time}", "date"], ["{page} / {pages}", "page"], ["{filters}", "filters"], [t("printCount", { count: "{count}" }), "count"]]
      .filter(([, name]) => (name !== "logo" || printing.logo) && (name !== "subtitle" || printing.subtitle));
    const rows = ["header", "footer"].map((band) => h("div", { className: "omgr-print-spots", role: "group", "aria-label": t(`print.${band}`) }, h("span", { text: t(`print.${band}`) }), ...["left", "center", "right"].map((spot) => {
      const given = printing[band]?.[spot] ?? "";
      const now = this.#setup[band]?.[spot] ?? given;
      const write = (value) => set({ [band]: { ...this.#setup[band], [spot]: value } });
      const own = h("input", { className: "omgr-input", type: "text", maxlength: "200", "aria-label": `${t(`print.${band}`)} ${t(`printSpot.${spot}`)}`, on: { change: () => write(own.value) } });
      const known = choices.some(([text]) => text === now);
      own.value = typeof now === "string" && !known ? now : "";
      own.hidden = known || typeof now !== "string";
      const list = [...choices.map(([text, name]) => [text, t(`printItem.${name}`)]), ...(typeof given === "function" ? [["given", t("printItem.given")]] : []), ["own", t("printItem.own")]];
      const picker = select(list, typeof now === "function" ? "given" : known ? now : "own", (value) => {
        own.hidden = value !== "own";
        if (value === "own") own.focus();
        else if (value === "given") {
          const { [spot]: _, ...rest } = this.#setup[band] ?? {};
          set({ [band]: Object.keys(rest).length > 0 ? rest : undefined });
        } else write(value);
      });
      picker.setAttribute("aria-label", `${t(`print.${band}`)} ${t(`printSpot.${spot}`)}`);
      return h("div", {}, picker, own);
    })));
    return h("details", { className: "omgr-print-more" }, h("summary", { text: t("printBands") }), ...rows);
  }

  // ── 미리보기 ──────────────────────────────────────────────────

  #pane() {
    const { t } = this.#view;
    const parts = this.#parts;
    const turn = (step) => button(t(step < 0 ? "printPrevious" : "printNext"), () => this.#go(this.#pageNow() + step));
    parts.previous = turn(-1);
    parts.next = turn(1);
    parts.number = h("span", { className: "omgr-print-number", "aria-live": "polite" });
    const zoom = h("select", { className: "omgr-input", "aria-label": t("printZoom"), on: { change: () => { this.#zoom = zoom.value === "fit" ? "fit" : Number(zoom.value); this.#fit(); } } },
      h("option", { value: "fit", text: t("printZoomFit") }), ...ZOOMS.map((value) => h("option", { value: String(value), text: `${value * 100}%` })));
    zoom.value = String(this.#zoom);
    parts.place = h("div", { className: "omgr-print-place" });
    parts.stage = h("div", { className: "omgr-print-stage", tabindex: "0", role: "group", "aria-label": t("printPreview"), on: { scroll: () => this.#count() } }, parts.place);
    parts.pane = h("div", { className: "omgr-print-pane", hidden: "" }, h("div", { className: "omgr-print-bar" }, parts.previous, parts.number, parts.next, zoom), parts.stage);
    return parts.pane;
  }

  #choice(server = false) {
    return { scope: this.#scope, cells: this.#scope === "cells" ? this.#cells : null, columns: this.#columns, setup: this.#setup, reason: this.#reason, server };
  }

  /** 인쇄할 쪽을 만들어 보인다. */
  async #look() {
    this.#leave();
    const { pane, place, root } = this.#parts;
    pane.hidden = false;
    root.dataset.preview = "";
    const made = await this.#try((turn) => this.#layer.preview(this.#choice(), place, { work: turn, progress: (progress) => { if (this.#busy) this.#draw(progress); } }));
    if (!made) {
      if (!this.#made && this.isOpen && !this.#busy) this.#leave();
      return;
    }
    this.#hold(made);
    // 자리의 너비가 바뀌면 다시 맞춘다.
    this.#watch = new ResizeObserver(() => this.#fit());
    this.#watch.observe(this.#parts.stage);
    // 좁은 화면에서는 설정의 아래에 있다.
    pane.scrollIntoView({ block: "nearest" });
    this.#draw();
  }

  #hold(made) {
    this.#made = made;
    this.#base = made;
    this.#fit();
    this.#draw();
  }

  /** 받은 행은 그대로 두고 쪽만 다시 나눈다. 고르던 자리의 초점을 잃지 않게 창을 막지 않는다. */
  async #relay() {
    this.#owed = false;
    if (!this.#base) return;
    this.#made = null;
    this.#draw();
    try {
      // 나누는 사이에 또 고르면 앞의 것은 버린다.
      const next = await this.#base.relay(this.#setup);
      if (next && this.isOpen) this.#hold(next);
    } catch (error) {
      if (!this.isOpen) return;
      this.#leave();
      this.#error = codeOf(error);
      this.#draw();
    }
  }

  /** 미리보기를 치운다. */
  #leave() {
    clearTimeout(this.#later);
    this.#owed = false;
    this.#watch?.disconnect();
    this.#watch = null;
    this.#made = null;
    this.#base = null;
    this.#layer.leave();
    const { pane, root } = this.#parts;
    if (!pane) return;
    pane.hidden = true;
    delete root.dataset.preview;
  }

  /** 보던 쪽이 지금 볼 수 있는 자료와 달라졌다. */
  outdated() {
    if (!this.#made || this.#busy) return;
    this.#leave();
    this.#error = "PRINT_SCOPE_CHANGED";
    this.#draw();
  }

  #fit() {
    if (!this.#made?.page) return;
    const { place, stage } = this.#parts;
    const { frame, width, tall, tops } = this.#made.page.show();
    const size = this.#zoom === "fit" ? Math.min(Math.max((stage.clientWidth - 2) / width, 0.1), 1.5) : this.#zoom;
    this.#spots = tops.map((top) => top * size);
    frame.style.transform = `scale(${size})`;
    place.style.width = `${width * size}px`;
    place.style.height = `${tall * size}px`;
    this.#count();
  }

  /** 쪽마다의 위치(px) */
  #spots = [];

  #pageNow() {
    const { scrollTop, clientHeight, scrollHeight } = this.#parts.stage;
    if (scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 1) return this.#spots.length - 1;
    return Math.max(this.#spots.findLastIndex((top) => top <= scrollTop + clientHeight / 3), 0);
  }

  #go(page) {
    this.#parts.stage.scrollTop = this.#spots[Math.min(Math.max(page, 0), this.#spots.length - 1)];
  }

  #count() {
    if (!this.#made) return;
    const now = this.#pageNow();
    const { next, number, previous } = this.#parts;
    setText(number, this.#view.t("printPageOf", { page: now + 1, pages: this.#spots.length }));
    previous.disabled = now === 0;
    next.disabled = now === this.#spots.length - 1;
  }

  /** 셀 범위를 고르면 그 범위의 열만 남긴다. 뒤에 더하거나 뺄 수 있다. */
  #pickColumns() {
    if (this.#scope === "cells" && this.#cells) this.#without = new Set(this.#parts.boxes.map(({ key }) => key).filter((key) => !this.#cells.columns.includes(key)));
    else if (this.#scopeWas === "cells") this.#without.clear();
    this.#scopeWas = this.#scope;
    for (const { key, input } of this.#parts.boxes) input.checked = !this.#without.has(key);
  }

  #scopeWas = null;

  #counts() {
    const { cells, snapshot: { matched, total, pageKeys, selectedCount } } = this.#view;
    return { all: matched ?? total ?? (this.#view.uncounted ? null : 0), page: pageKeys.length, selected: selectedCount, cells: cells.snapshot.count };
  }

  get #columns() {
    return this.#layer.columns.filter(({ key }) => !this.#without.has(key));
  }

  #changed(what = "rows") {
    this.#error = null;
    this.#estimate();
    const watching = this.#watch !== null;
    if (watching && what === "rows") {
      this.#leave();
      // 승인을 받아야 하는 표는 고를 때마다 다시 묻지 않는다.
      if (!this.#layer.rule.approval && this.#columns.length > 0 && this.#error === null) this.#later = setTimeout(() => this.#look(), SETTLE);
    } else if (watching && this.#error === null) {
      clearTimeout(this.#later);
      this.#owed = true;
      this.#later = setTimeout(() => { this.#relaying = this.#relay(); }, SETTLE);
    }
    this.#draw();
  }

  /** 행을 새로 받지 않고 알 수 있는 건수와 쪽수 */
  #estimate() {
    this.#plan = null;
    try {
      // 고른 용지에 정해 둔 여백을 빼면 자리가 없을 수 있다.
      readSetup(this.#setup, this.#setup, "");
      const request = this.#layer.request(this.#scope, this.#scope === "cells" ? this.#cells : null);
      this.#plan = { count: request.count, limit: request.count !== null && request.count > this.#layer.max, ...this.#layer.estimate({ request, columns: this.#columns, setup: this.#setup }) };
    } catch (error) {
      if (!(error instanceof OmgrError)) throw error;
      this.#error = error.code === "OPTION_INVALID" ? "printNoRoom" : error.code;
    }
  }

  #draw(progress = null) {
    const { t } = this.#view;
    this.#awaiting = this.#busy ? progress?.approval ?? null : null;
    if (this.#parts.check) this.#parts.check.hidden = this.#awaiting === null;
    const { boxes, chosen, form, go, look, plan, reason, send, warning } = this.#parts;
    if (!go) return;
    const count = this.#columns.length;
    setText(chosen, t("printColumns", { count, total: boxes.length }));
    form.inert = this.#busy;
    mark(form, "aria-busy", this.#busy);
    const exact = this.#made && { ...this.#made.page.result, count: this.#made.count };
    const { count: rows = null, pages = null, factor = 1, across = 1, limit = false } = exact ?? this.#plan ?? {};
    const single = this.#setup.scale === "page";
    setText(plan, this.#busy ? progress?.approval ? approvalText(progress.approval, t) : progress ? t(progress.total === null ? "printLoadingOpen" : "printLoading", progress) : t("printPreparing")
      : rows === null ? "" : pages === null || limit ? t("printCount", { count: rows }) : t(exact ? "printPlanExact" : "printPlan", { count: rows, pages }));
    const notes = [];
    if (this.#badScale) notes.push(t("printBadScale", { from: SCALES[0], to: SCALES[1] }));
    else if (this.#error === "printNoRoom") notes.push(t("printNoRoom"));
    else if (this.#error) notes.push(t.error(this.#error));
    else if (count === 0) notes.push(t.error("PRINT_NO_COLUMNS"));
    else if (limit) notes.push(t(send ? "printLimitSend" : "printLimit", { count: this.#layer.max }));
    else if (single && pages > 1) notes.push(t.error("PRINT_TOO_SMALL"));
    else if (factor < SMALL && rows !== null) notes.push(t("printSmall", { percent: Math.round(factor * 100) }));
    if (across > 1 && !this.#error && !limit) notes.push(t("printAcross", { count: across }));
    if (!this.#error && this.#view.edits?.rows.length > 0) notes.push(t("printUnsaved"));
    setText(warning, this.#busy ? "" : notes.join(" "));
    warning.hidden = warning.textContent === "";
    this.#presets?.refresh();
    const ready = !this.#busy && !this.#badScale && count > 0 && !(reason.required && this.#reason === "");
    go.disabled = !ready || limit || (single && pages > 1) || (this.#error !== null && this.#plan === null);
    if (look) {
      look.disabled = go.disabled;
      setText(look, t(this.#watch ? "printPreviewHide" : "printPreview"));
    }
    if (send) send.disabled = !ready || rows > this.#layer.rule.max || (this.#error !== null && this.#plan === null);
  }

  /** 창을 막고 `run`을 한다. 그만뒀거나 하지 못했으면 null이다. */
  async #try(run) {
    const turn = new AbortController();
    this.#turn = turn;
    this.#busy = true;
    this.#error = null;
    this.#draw();
    try {
      const result = await run(turn);
      if (this.#turn !== turn) return null;
      this.#busy = false;
      this.#draw();
      return result;
    } catch (error) {
      if (this.#turn !== turn) return null;
      this.#busy = false;
      this.#leave();
      this.#error = codeOf(error);
      this.#draw();
      this.#view.report(this.#error);
      return null;
    }
  }

  async #run(server) {
    if (!server && this.#base) {
      // 고른 설정으로 다시 나눈 쪽을 인쇄한다. 앞의 쪽은 쓰지 않는다.
      if (this.#owed) {
        clearTimeout(this.#later);
        this.#relaying = this.#relay();
      }
      await this.#relaying;
      if (!this.#made) return;
    }
    const made = server ? null : this.#made;
    const result = await this.#try((turn) => {
      const options = { work: turn, progress: (progress) => { if (this.#busy) this.#draw(progress); } };
      return made ? this.#layer.finish(this.#choice(), options) : this.#layer.run(this.#choice(server), options);
    });
    if (result === null) return;
    // 미리 본 쪽은 이 창 안에 있으므로 인쇄 창을 닫은 뒤에 치운다.
    if (made) await made.closed;
    this.close();
    const { t } = this.#view;
    if (server) this.#view.say(t("printSent"), `job:${result.jobId}`);
    else if (result.excluded > 0) this.#view.say(t("printExcluded", { count: result.excluded }));
  }
}
