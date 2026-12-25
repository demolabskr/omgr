// 파일 가져오기 창과 표 위로 끌어 놓기. 흐름은 import-flow.js가 맡고 여기서는 그리기만 한다.

import { cellText } from "./cell-kinds.js";
import { OmgrError, randomKey } from "./core.js";
import { openDialog } from "./dialog.js";
import { button, h, mark, saveBlob, setText, stepButton } from "./dom.js";
import { ImportFlow, REVIEW_ROWS } from "./import-flow.js";
import { secondsLeft } from "./retry.js";

const ENCODINGS = ["utf-8", "cp949", "utf-16le", "utf-16be"];
const DELIMITERS = [",", "\t", ";", "|"];
const ACCEPT = { xlsx: ".xlsx", csv: ".csv,.txt", json: ".json,.jsonl,.ndjson" };
const FILTERS = ["all", "error", "new", "changed", "same", "missing", "excluded"];
const STAGES = ["pick", "setup", "review"];
/** 작게 보일 그림과 적을 병합 범위의 수 */
const PICTURES = 60;
const RANGES = 5;
/** 열을 연결할 때 보이는 예시 행 */
const SAMPLE_ROWS = 5;
const CODES = [
  "REQUIRED", "NUMBER_INVALID", "DATE_INVALID", "DATE_AMBIGUOUS", "BOOLEAN_INVALID", "OPTION_UNKNOWN", "NULL_NOT_ALLOWED", "EMPTY_NOT_ALLOWED",
  "FORMULA_WITHOUT_RESULT", "CELL_ERROR", "TEXT_TOO_LONG", "KEY_MISSING", "KEY_DUPLICATE", "KEY_EXISTS", "KEY_NOT_FOUND", "KEY_AMBIGUOUS", "INVALID", "CHECK_FAILED",
];

const isEmpty = (value) => value === null || value === undefined || value === "" || typeof value === "object";
/** `B3`, `A1:B2` */
function cellName(row, column) {
  let name = "";
  for (let left = column; left > 0; left = Math.floor((left - 1) / 26)) name = String.fromCharCode(65 + ((left - 1) % 26)) + name;
  return `${name}${row}`;
}
const rangeName = ({ row, column, rows, columns }) => `${cellName(row, column)}:${cellName(row + rows - 1, column + columns - 1)}`;
const tabName = (delimiter) => (delimiter === "\t" ? "tab" : delimiter);

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** 붙여 넣은 글자를 파일처럼 만든다. 표에서 복사한 글자는 탭으로 나뉘어 있다. */
export function pastedFile(text, name) {
  if (/^\s*[[{]/.test(text) && (!text.includes("\t") || isJson(text))) return new File([text], `${name}.json`);
  const file = new File([text], `${name}.csv`);
  file.read = { csv: { encoding: "utf-8", ...(text.includes("\t") ? { delimiter: "\t" } : {}) } };
  return file;
}

export class ImportPanel {
  #view;
  #flow = null;
  /** 열린 창 `{ element, close }` */
  #dialog = null;
  #body;
  #steps;
  #status;
  #stage = null;
  /** 고친 것이 있어 한 번 더 물은 뒤다. */
  #asked = false;
  /** 본문을 바꾸는 사이에 떼이는 입력란의 blur는 사용자가 떠난 것이 아니다. */
  #drawing = false;
  #touched = false;
  #overlay = null;
  /** 창을 닫은 뒤에도 반영을 마저 하는 흐름 */
  #detached = new Set();
  /** 재시도를 기다리는 동안 남은 시간을 다시 적는다. */
  #tick = null;

  constructor(view) {
    this.#view = view;
    if (!view.options.importing) return;
    const { host } = view;
    for (const name of ["dragenter", "dragover"]) host.addEventListener(name, this.#onDrag);
    host.addEventListener("dragleave", this.#onLeave);
    host.addEventListener("drop", this.#onDrop);
  }

  get isOpen() {
    return this.#dialog !== null;
  }

  dispose() {
    const { host } = this.#view;
    for (const name of ["dragenter", "dragover"]) host.removeEventListener(name, this.#onDrag);
    host.removeEventListener("dragleave", this.#onLeave);
    host.removeEventListener("drop", this.#onDrop);
    this.#dropping(false);
    this.#flow?.dispose();
    for (const flow of this.#detached) flow.dispose();
    this.#dialog?.close();
  }

  // ── 열고 닫기 ─────────────────────────────────────────────────

  open(files = []) {
    if (!this.isOpen) this.#build();
    if (files.length > 0) this.#flow.add(files);
  }

  /** `flow`는 창을 닫고 이어서 하던 반영이다. */
  #build(flow = null) {
    const view = this.#view;
    const { t } = view;
    this.#flow = flow ?? new ImportFlow(view, () => this.#render());
    flow?.listen(() => this.#render());
    this.#steps = h("ol", { className: "omgr-import-steps" });
    this.#body = h("div", { className: "omgr-import-body omgr-wait" });
    this.#status = h("div", { className: "omgr-import-status", role: "status" });
    this.errorsButton = button(t("importErrors"), () => this.#saveErrors());
    this.backButton = button(t("importBack"), () => this.#back());
    this.stopButton = button(t("importStop"), () => this.#flow.stop());
    this.nowButton = button(t("jobAction.now"), () => this.#flow.sending?.wait?.skip());
    this.progress = h("progress", { className: "omgr-progress", max: "1", "aria-label": t("importBusy.applying"), hidden: "" });
    this.primary = stepButton(() => this.#next(), "omgr-button omgr-primary");
    const content = h("div", { className: "omgr-import" }, this.#steps, this.#body,
      h("div", { className: "omgr-import-foot" }, this.#status, this.progress, h("div", { className: "omgr-export-actions" }, this.nowButton, this.stopButton, this.errorsButton, this.backButton, this.primary)));
    this.#dialog = openDialog(view, { label: t("command.import"), content, leave: () => this.close(), closed: () => this.#closed() });
    this.#dialog.element.classList.add("omgr-import-dialog");
    this.#dialog.element.addEventListener("paste", this.#onPaste);
    this.#stage = null;
    this.#render();
  }

  /** 표의 화면을 다시 만드는 동안 창을 접어 둔다. 하던 일은 이어지고, 돌려준 함수를 부르면 새 언어로 다시 연다. */
  fold() {
    if (!this.isOpen) return () => {};
    const [flow, touched] = [this.#flow, this.#touched];
    flow.listen(() => {});
    this.#dialog.close();
    return () => {
      this.#build(flow);
      this.#touched = touched;
    };
  }

  /** 고친 것이 있으면 한 번 더 눌러야 닫힌다. `force`면 묻지 않는다. */
  close({ force = false } = {}) {
    if (!this.isOpen) return;
    const { t } = this.#view;
    const flow = this.#flow;
    if (!force && !this.#asked && this.#touched && ["review", "confirm"].includes(flow.stage) && flow.busy !== "applying") {
      this.#asked = true;
      setText(this.#status, t("importCloseAgain"));
      return;
    }
    const applying = flow.busy === "applying";
    if (!force && !this.#asked && flow.stage === "halted" && !applying) {
      this.#asked = true;
      setText(this.#status, t("importLeaveAgain"));
      return;
    }
    this.#dialog.close();
    if (applying && !force && flow.many) {
      this.#background(flow);
      return;
    }
    if (!applying || force) flow.dispose();
    else {
      // 이미 보낸 일은 멈추지 않고 끝난 뒤 결과를 알린다.
      this.#view.say(t("importContinues"));
      this.#detached.add(flow);
      flow.settled.finally(() => this.#detached.delete(flow));
      flow.detach(() => this.#view.say(flow.result ? this.#resultText(flow.result) : this.#errorText(flow.error)));
    }
  }

  /** 나눠 보내던 반영을 작업 목록에서 이어서 보인다. 멈추면 다시 열어 이어 갈 수 있다. */
  #background(flow) {
    const { jobs, t } = this.#view;
    const jobId = randomKey();
    const createdAt = new Date().toISOString();
    const title = flow.files.map(({ name }) => name).join(", ");
    const job = () => {
      const base = { jobId, kind: "import", title, createdAt };
      if (flow.busy) return { ...base, status: flow.stopping ? "cancelling" : "running", done: flow.sending?.sent, total: flow.sending?.rows, progress: flow.sending ? flow.sending.sent / flow.sending.rows : undefined };
      if (flow.stage === "done") {
        const { applied, failed, skipped } = flow.result;
        return { ...base, status: applied === 0 && failed > 0 ? "failed" : failed + skipped > 0 ? "partial" : "done", applied, excluded: failed + skipped, ...(applied === 0 && failed > 0 ? { code: "IMPORT_REFUSED" } : {}) };
      }
      // 원본이 바뀌어 확인 화면으로 돌아왔으면 사용자가 다시 봐야 한다.
      const code = flow.error?.code ?? (flow.notice === "importChanged" ? "IMPORT_CHANGED" : null);
      return { ...base, status: code ? "failed" : "cancelled", applied: flow.sending?.applied, ...(code ? { code } : {}) };
    };
    const via = {
      open: () => this.#reopen(flow, jobId),
      stop: () => flow.dispose(),
      cancel: async () => {
        flow.stop();
        await flow.settled;
        return job();
      },
    };
    const tell = jobs.adopt(job(), via);
    flow.listen(() => {
      const now = job();
      if (now.status === "done") {
        // 다시 볼 것이 없으면 읽은 파일을 버린다.
        delete via.open;
        flow.dispose();
      }
      tell(now);
    });
    this.#view.say(t("importContinues"));
  }

  #reopen(flow, jobId) {
    if (this.isOpen || !this.#view.commands.connected("import")) return;
    this.#view.windows.close("jobs");
    this.#view.jobs.drop(jobId, { stop: false });
    this.#build(flow);
  }

  /** 창이 닫혔다. 하던 일을 어떻게 할지는 닫은 쪽이 정한다. */
  #closed() {
    clearInterval(this.#tick);
    this.#tick = null;
    this.#forgetPictures();
    this.#dialog = null;
    this.#flow = null;
    this.#asked = false;
    this.#touched = false;
  }

  // ── 끌어 놓기와 붙여넣기 ───────────────────────────────────────

  #onDrag = (event) => {
    if (!event.dataTransfer?.types.includes("Files") || !this.#view.commands.connected("import")) return;
    // 막지 않으면 브라우저가 그 파일을 열어 화면이 사라진다.
    event.preventDefault();
    const able = this.#view.commands.enabled("import") && !this.#flow?.busy;
    event.dataTransfer.dropEffect = able ? "copy" : "none";
    this.#dropping(able);
  };

  #onLeave = (event) => {
    if (!this.#view.host.contains(event.relatedTarget)) this.#dropping(false);
  };

  #onDrop = (event) => {
    if (!event.dataTransfer?.types.includes("Files") || !this.#view.commands.connected("import")) return;
    event.preventDefault();
    this.#dropping(false);
    const files = [...event.dataTransfer.files];
    if (files.length > 0 && this.#view.commands.run("import")) this.open(files);
  };

  #dropping(on) {
    const { host, t } = this.#view;
    if (on === Boolean(this.#overlay)) return;
    if (on) {
      this.#overlay = h("div", { className: "omgr-drop", "aria-hidden": "true" }, h("span", { text: t("importDrop") }));
      (this.#dialog?.element ?? host).append(this.#overlay);
    } else {
      this.#overlay.remove();
      this.#overlay = null;
    }
  }

  #onPaste = (event) => {
    if (event.target.closest?.("input, textarea") || !["pick", "setup"].includes(this.#flow.stage)) return;
    const { files } = event.clipboardData;
    const text = event.clipboardData.getData("text/plain");
    if (files.length === 0 && text.trim() === "") return;
    event.preventDefault();
    this.#flow.add(files.length > 0 ? [...files] : [pastedFile(text, this.#view.t("importPasted"))]);
  };

  // ── 단추 ─────────────────────────────────────────────────────

  #next() {
    const flow = this.#flow;
    this.#asked = false;
    switch (flow.stage) {
      case "pick":
        return flow.files.length === 0 ? this.fileInput.click() : flow.back("setup");
      case "setup":
        return flow.review();
      case "review":
        if (flow.block === "compare") return this.close({ force: true });
        return flow.block === "stale" ? flow.recheck() : flow.submit();
      case "confirm":
        return flow.submit({ confirmed: true });
      case "halted":
        return flow.resume();
      default:
        return flow.result.failed > 0 ? flow.fixFailed() : this.close({ force: true });
    }
  }

  #back() {
    const { stage } = this.#flow;
    if (stage === "done") this.#flow.fixFailed();
    else if (stage === "confirm") this.#flow.show("all").then(() => this.#flow?.back("review"));
    else this.#flow.back(STAGES[STAGES.indexOf(stage) - 1] ?? "pick");
  }

  async #saveErrors() {
    const { t, columnsByKey } = this.#view;
    const columns = [...columnsByKey].map(([key, { title }]) => [`COLUMN:${key}`, title]);
    const names = Object.entries({ FILE: "importFile", SHEET: "importSheet", ROW: "importRow", COLUMN: "importColumn", REASON: "importReason" }).map(([code, name]) => [code, t(name)]);
    const bytes = await this.#flow.errors(Object.fromEntries([...names, ...columns, ...CODES.map((code) => [code, t(`cellError.${code}`)])]));
    if (bytes) saveBlob(new Blob([bytes], { type: "text/csv" }), `${t("importErrors")}.csv`);
  }

  // ── 그리기 ───────────────────────────────────────────────────

  #render() {
    if (!this.isOpen) return;
    const flow = this.#flow;
    // 일을 시작할 때 본문을 바꾸면 누르던 단추와 쓰던 글자가 사라진다.
    if (!flow.busy) {
      const root = this.#view.host.getRootNode();
      const { activeElement: active } = root;
      const kept = this.#body.contains(active) ? { name: active.dataset.focus, value: active.value, text: active.tagName === "INPUT" && active.type === "text" && active.value !== active.defaultValue } : null;
      const { scrollLeft = 0 } = this.#body.querySelector(".omgr-import-scroll") ?? {};
      const parts = { pick: () => this.#pick(), setup: () => this.#setup(), review: () => this.#review(), confirm: () => this.#confirm(), halted: () => this.#halted(), done: () => this.#done() }[flow.stage]().filter(Boolean);
      this.#drawing = true;
      this.#body.replaceChildren(...parts);
      this.#drawing = false;
      const scroll = this.#body.querySelector(".omgr-import-scroll");
      if (scroll) scroll.scrollLeft = scrollLeft;
      this.#drawSteps();
      if (this.#stage !== flow.stage) {
        const first = this.#stage === null;
        this.#stage = flow.stage;
        if (!first) this.#body.querySelector("h3").focus();
      } else if (kept?.name) {
        const next = this.#body.querySelector(`[data-focus="${CSS.escape(kept.name)}"]`);
        if (next && kept.text) next.value = kept.value;
        next?.focus({ preventScroll: true });
      }
    }
    this.#drawFoot();
  }

  /** 그림을 처음 펼칠 때 읽고, 창을 닫거나 다른 파일을 읽으면 버린다. */
  #thumbnails = new Map();
  #shownPictures = false;

  #forgetPictures() {
    for (const address of this.#thumbnails.values()) address.then((url) => url && URL.revokeObjectURL(url));
    this.#thumbnails.clear();
    this.#shownPictures = false;
  }

  #thumbnail(file, picture) {
    const name = `${file.place}:${picture.id}`;
    if (!this.#thumbnails.has(name)) this.#thumbnails.set(name, this.#flow.picture(file, picture).then((blob) => URL.createObjectURL(blob), () => null));
    return this.#thumbnails.get(name);
  }

  /** 파일에 붙은 그림이 어느 시트의 어느 셀에 있는지. 가져오지 않는 그림이라도 있다는 것은 알린다. */
  #pictures() {
    const { t, columnsByKey } = this.#view;
    const { files, options } = this.#flow;
    const all = files.flatMap((file) => (file.pictures ?? []).map((picture) => ({ file, picture })));
    if (all.length === 0) return null;
    const list = h("ul", { className: "omgr-import-pictures" });
    const draw = () => {
      if (list.children.length > 0) return;
      list.append(...all.slice(0, PICTURES).map(({ file, picture }) => {
        const { sheet, row, column, name } = picture;
        const link = sheet === file.sheet ? file.links.find(({ index, key }) => index === column - 1 && key !== null) : null;
        const image = h("img", { alt: name || t("importPicture"), loading: "lazy" });
        this.#thumbnail(file, picture).then((url) => { if (url) image.src = url; });
        return h("li", {}, image, h("span", { className: "omgr-import-hint", text: [files.length > 1 && file.name, `${sheet} ${cellName(row, column)}`, link && columnsByKey.get(link.key).title].filter(Boolean).join(" · ") }));
      }));
    };
    const details = h("details", { className: "omgr-export-more", on: { toggle: () => { this.#shownPictures = details.open; if (details.open) draw(); } } },
      h("summary", { "data-focus": "import-pictures", text: t(options.images ? "importPictures" : "importPicturesLeft", { count: all.length }) }), list,
      all.length > PICTURES && h("p", { className: "omgr-import-hint", text: t("importPicturesMore", { count: all.length - PICTURES }) }));
    if (this.#shownPictures) {
      details.open = true;
      draw();
    }
    return details;
  }

  /** 제목 아래의 병합한 셀. 비워 두면 빠진 값으로 보이므로 채울지 묻는다. */
  #merges({ place, notes, header, read }) {
    const { t } = this.#view;
    const ranges = notes.mergedList ?? [];
    const under = header ? header.row + (header.rows ?? 1) - 1 : 0;
    const inside = ranges.filter(({ row, rows }) => row + rows - 1 > under);
    if (inside.length === 0) return null;
    const names = inside.slice(0, RANGES).map(rangeName).join(", ");
    const fill = h("input", { type: "checkbox", "data-focus": `merged:${place}`, on: { change: () => this.#flow.configure(place, { xlsx: { merged: fill.checked ? "repeat" : "first" } }) } });
    fill.checked = read.xlsx?.merged === "repeat";
    return h("div", { className: "omgr-import-ask" }, h("span", { text: t(inside.length > RANGES ? "importMergedMore" : "importMerged", { names, count: inside.length - RANGES }) }),
      h("label", { className: "omgr-choice" }, fill, h("span", { text: t("importMergedFill") })));
  }

  #heading(text) {
    return h("h3", { className: "omgr-import-title", tabindex: "-1", text });
  }

  /** 위의 단계 이름과 같은 제목은 눈에 보이지 않게 두고, 단계가 바뀐 것을 화면 낭독기에 알리는 데만 쓴다. */
  #stepHeading(stage) {
    return h("h3", { className: "omgr-unseen", tabindex: "-1", text: this.#view.t(`importStep.${stage}`) });
  }

  #drawSteps() {
    const { t } = this.#view;
    const at = STAGES.indexOf(this.#flow.stage);
    const now = at < 0 ? STAGES.length - 1 : at;
    this.#steps.replaceChildren(...STAGES.map((stage, index) => h("li", index === now ? { "aria-current": "step", text: t(`importStep.${stage}`) } : { text: t(`importStep.${stage}`) })));
  }

  #drawFoot() {
    const { t } = this.#view;
    const flow = this.#flow;
    const { stage, busy, block, counts } = flow;
    const failed = flow.files.some(({ error }) => error);
    const label = {
      pick: () => t(flow.files.length === 0 ? "importChoose" : "importNext"),
      setup: () => t("importReview"),
      review: () => {
        if (block === "errors") return t("importFixFirst", { count: counts.error });
        if (block === "nothing") return t("importNothing");
        if (block === "stale") return t("importRecheck");
        return block === "compare" ? t("importClose") : this.#parts(flow.outcome);
      },
      confirm: () => this.#parts(flow.outcome),
      halted: () => t("importResume"),
      done: () => t(flow.result.failed > 0 ? "importFixFailed" : "importClose"),
    }[stage]();
    setText(this.primary, label);
    const blocked = {
      pick: failed, setup: !flow.linked, review: ["errors", "nothing"].includes(block),
      confirm: !this.confirmBox?.checked, halted: false, done: false,
    }[stage];
    this.primary.disabled = blocked || (busy !== null && busy !== "editing");
    this.primary.classList.toggle("omgr-danger-button", stage === "confirm");
    const left = stage === "done" && flow.result.failed === 0 ? flow.result.left : 0;
    this.backButton.hidden = left === 0 && (["pick", "halted", "done"].includes(stage) || (stage === "review" && flow.partial));
    setText(this.backButton, left > 0 ? t("importFixLeft", { count: left }) : t("importBack"));
    this.backButton.disabled = busy !== null && busy !== "editing";
    this.errorsButton.hidden = stage !== "review" || !(counts.error > 0);
    this.#drawSending(flow);
    const text = busy && busy !== "editing" ? this.#busyText(flow) : flow.error ? this.#errorText(flow.error) : flow.notice ? t(flow.notice) : "";
    if (!this.#asked || text) setText(this.#status, text);
    this.#status.classList.toggle("omgr-error", !busy && flow.error !== null);
    mark(this.#body, "aria-busy", busy !== null);
  }

  #drawSending({ many, busy, sending, stopping }) {
    this.stopButton.hidden = !(many && busy === "applying");
    const on = !this.stopButton.hidden && sending !== null;
    this.progress.hidden = !on;
    this.nowButton.hidden = !on || !sending.wait;
    this.stopButton.disabled = stopping;
    if (on) this.progress.value = sending.sent / sending.rows;
    const waiting = on && sending.wait !== null;
    if (waiting && this.#tick === null) this.#tick = setInterval(() => this.#drawFoot(), 1000);
    else if (!waiting && this.#tick !== null) {
      clearInterval(this.#tick);
      this.#tick = null;
    }
  }

  #busyText({ many, busy, sending, stopping }) {
    const { t } = this.#view;
    if (busy !== "applying" || !many) return t(`importBusy.${busy}`);
    if (stopping) return t("importStopping");
    if (!sending) return t(`importBusy.${busy}`);
    const { sent, rows, wait } = sending;
    const sentText = t("importSending", { sent, total: rows });
    return wait ? `${sentText} ${t("jobWait", { seconds: secondsLeft(wait.until), next: wait.next, limit: wait.limit })}` : sentText;
  }

  #errorText(error) {
    const { t } = this.#view;
    if (!error) return "";
    const { code, detail } = error;
    if (code === "FILE_TOO_MANY") return t("error.FILE_TOO_MANY", { count: detail.count });
    return t.error(code);
  }

  /** «97행 추가, 3행 제외» */
  #parts({ added = 0, changed = 0, removed = 0, skipped = 0, failed = 0 }) {
    const { t } = this.#view;
    return Object.entries({ importAdd: added, importChange: changed, importRemove: removed, importSkip: skipped, importFail: failed })
      .filter(([, count]) => count > 0).map(([name, count]) => t(name, { count })).join(", ");
  }

  #resultText(result) {
    return this.#parts(result) || this.#view.t("importNothing");
  }

  // ── 1. 파일 ──────────────────────────────────────────────────

  #pick() {
    const { t } = this.#view;
    const flow = this.#flow;
    const { formats, source, maxFiles } = flow.options;
    this.fileInput = h("input", {
      type: "file", accept: formats.map((name) => ACCEPT[name] ?? `.${this.#view.options.addedFiles.find(({ key }) => key === name).extension}`).join(","), "data-focus": "import-file", className: "omgr-import-file",
      "aria-label": t("importChoose"), ...(maxFiles > 1 ? { multiple: "" } : {}),
      on: { change: () => { if (this.fileInput.files.length > 0) flow.add([...this.fileInput.files]); } },
    });
    return [
      this.#stepHeading("pick"),
      h("label", { className: "omgr-import-zone" }, this.fileInput, h("strong", { text: t("importPick") }),
        h("span", { className: "omgr-import-hint", text: t("importPickHint", { formats: formats.map((name) => this.#view.formatLabel(name)).join(", ") }) })),
      source && h("div", {}, button(t("importSource"), () => flow.source())),
      flow.files.length > 0 && h("ul", { className: "omgr-import-files" }, ...flow.files.map((file) => this.#file(file))),
    ];
  }

  #file({ place, name, rowCount, error }) {
    const { t } = this.#view;
    return h("li", {}, h("span", { className: "omgr-import-name", text: name }),
      h("span", error ? { className: "omgr-error", text: this.#errorText(error) } : { className: "omgr-import-hint", text: t("importRows", { count: rowCount ?? 0 }) }),
      Object.assign(button(t("importRemoveFile"), () => this.#flow.remove(place)), { ariaLabel: `${name} ${t("importRemoveFile")}` }));
  }

  // ── 2. 열 연결 ────────────────────────────────────────────────

  #setup() {
    const { t } = this.#view;
    const { files, missing } = this.#flow;
    return [
      this.#stepHeading("setup"),
      h("p", { className: "omgr-import-hint", text: t("importLinkHint") }),
      missing.length > 0 && h("p", { className: "omgr-export-warning", text: t("importRequired", { columns: missing.join(", ") }) }),
      ...files.map((file) => this.#fileSetup(file)),
      this.#pictures(),
    ];
  }

  #select(name, label, value, choices, run) {
    const field = h("select", { className: "omgr-input", "data-focus": name, on: { change: () => run(field.value) } },
      ...choices.map((choice) => h("option", { value: choice.value, text: choice.label })));
    if (!choices.some((choice) => choice.value === value)) field.prepend(h("option", { value, text: value }));
    field.value = value;
    return h("label", { className: "omgr-field" }, h("span", { text: label }), field);
  }

  #fileSetup(file) {
    const { t } = this.#view;
    const { place, name, format, sheets, sheet, header, headerSure, encoding, delimiter, paths, rowCount, notes } = file;
    const change = (value) => this.#flow.configure(place, value);
    const visible = sheets.filter(({ hidden }) => !hidden);
    const skip = this.#flow.options.skip.includes("sheet");
    const number = h("input", {
      className: "omgr-input omgr-import-number", type: "number", min: "1", value: String(header?.row ?? 1), "data-focus": `header:${place}`,
      on: { change: () => { if (number.validity.valid && number.value) change({ header: { row: Number(number.value), rows: header?.rows ?? 1 } }); } },
    });
    number.disabled = header === null;
    const none = h("input", { type: "checkbox", "data-focus": `no-header:${place}`, on: { change: () => change({ header: none.checked ? null : { row: 1 } }) } });
    none.checked = header === null;
    const hidden = notes.hiddenRows + notes.hiddenColumns > 0;
    return h("section", { className: "omgr-import-setup", "aria-label": name },
      h("div", { className: "omgr-import-name" }, h("strong", { text: name }), h("span", { className: "omgr-import-hint", text: t("importRows", { count: rowCount }) })),
      !skip && h("div", { className: "omgr-export-options" },
        visible.length > 1 && this.#select(`sheet:${place}`, t("importSheet"), sheet, visible.map((item) => ({ value: item.name, label: item.name })), (value) => change({ sheet: value })),
        format !== "json" && h("label", { className: "omgr-field" }, h("span", { text: t("importHeaderRow") }), number),
        format !== "json" && h("label", { className: "omgr-choice" }, none, h("span", { text: t("importNoHeader") })),
        format === "csv" && this.#select(`encoding:${place}`, t("option.encoding"), encoding?.name ?? ENCODINGS[0], ENCODINGS.map((value) => ({ value, label: t(`encoding.${value}`) })), (value) => change({ csv: { encoding: value } })),
        format === "csv" && this.#select(`delimiter:${place}`, t("option.delimiter"), delimiter ?? ",", DELIMITERS.map((value) => ({ value, label: t(`delimiter.${tabName(value)}`) })), (value) => change({ csv: { delimiter: value } })),
        format === "json" && paths.length > 1 && this.#select(`path:${place}`, t("importPath"), file.read.json?.path ?? paths[0], paths.map((value) => ({ value, label: value || t("importRoot") })), (value) => change({ json: { path: value } }))),
      headerSure === false && h("p", { className: "omgr-export-warning", text: t("importCheckHeader") }),
      encoding?.sure === false && h("p", { className: "omgr-export-warning", text: t("importCheckEncoding") }),
      hidden && h("p", { className: "omgr-import-hint", text: t("importHidden", { rows: notes.hiddenRows, columns: notes.hiddenColumns }) }),
      notes.unresolved > 0 && h("p", { className: "omgr-export-warning", text: t("importUnresolved", { count: notes.unresolved }) }),
      this.#merges(file),
      this.#linkTable(file));
  }

  /** 앞의 몇 행 위에서 열을 고른다. 값을 보면서 고를 수 있다. */
  #linkTable({ place, name, links, preview }) {
    const { t } = this.#view;
    const { targets } = this.#flow;
    const titleOf = (key) => targets.find((target) => target.key === key)?.title;
    const head = links.map(({ header, index, key, similar, settled }) => {
      const field = h("select", { className: "omgr-input", "aria-label": t("importLinkTo", { header }), "data-focus": `link:${place}:${index}`, on: { change: () => { this.#flow.link(place, index, field.value || null); } } },
        h("option", { value: "", text: t("importSkipColumn") }), ...targets.map((target) => h("option", { value: target.key, text: target.title })));
      field.value = key ?? "";
      return h("th", { scope: "col", ...(key === null ? { "data-off": "" } : {}) }, h("div", { className: "omgr-import-header", text: header }), field,
        !settled && similar.length > 0 && h("div", { className: "omgr-import-similar" }, ...similar.map((target) => button(t("importSimilar", { title: titleOf(target) }), () => this.#flow.link(place, index, target), "omgr-link-button"))));
    });
    const rows = preview.slice(0, SAMPLE_ROWS).map(({ cells }) => h("tr", {}, ...links.map(({ index, key }) => h("td", { ...(key === null ? { "data-off": "" } : {}), text: sample(cells[index]) }))));
    return h("div", { className: "omgr-import-scroll", tabindex: "0", role: "region", "aria-label": name },
      h("table", { className: "omgr-import-table" }, h("thead", {}, h("tr", {}, ...head)), h("tbody", {}, ...rows)));
  }

  // ── 3. 확인 ──────────────────────────────────────────────────

  #review() {
    const { t } = this.#view;
    const flow = this.#flow;
    const { counts, filter, options, mode } = flow;
    const total = { all: counts.total };
    const shown = FILTERS.filter((name) => name === "all" || counts[name] > 0 || name === filter);
    const unlinked = [...new Set(flow.files.flatMap(({ links }) => links.filter(({ key }) => key === null).map(({ header }) => header)))];
    return [
      this.#stepHeading("review"),
      options.modes.length > 1 && this.#modes(mode, options.modes),
      flow.units.length > 1 && this.#units(flow.units, flow.across),
      unlinked.length > 0 && h("p", { className: "omgr-import-hint", text: t("importUnlinked", { columns: unlinked.join(", ") }) }),
      ...this.#questions(),
      this.#pictures(),
      h("div", { className: "omgr-import-filters", role: "group", "aria-label": t("importShow") }, ...shown.map((name) =>
        h("button", { type: "button", className: "omgr-button", "aria-pressed": String(name === filter), "data-state": name, "data-focus": `import-filter:${name}`, text: `${t(`importState.${name}`)} ${(total[name] ?? counts[name] ?? 0).toLocaleString(this.#view.options.locale)}`, on: { click: () => flow.show(name) } }))),
      this.#rows(),
      this.#pages(),
    ];
  }

  #modes(current, modes) {
    const { t } = this.#view;
    return h("fieldset", { className: "omgr-fieldset" }, h("legend", { text: t("importMode") }),
      h("div", { className: "omgr-choices" }, ...modes.map((mode) => {
        const input = h("input", { type: "radio", name: "omgr-import-mode", value: mode, "data-focus": `import-mode:${mode}`, on: { change: () => this.#flow.setMode(mode) } });
        input.checked = mode === current;
        return h("label", { className: "omgr-choice", title: t(`importModeHint.${mode}`) }, input, h("span", { text: t(`importMode.${mode}`) }));
      })),
      h("p", { className: "omgr-import-hint", text: t(`importModeHint.${current}`) }));
  }

  /** 여러 파일에 오류가 있을 때의 반영 단위. 고르면 몇 행이 들어가는지 함께 적는다. */
  #units(units, current) {
    const { t } = this.#view;
    return h("fieldset", { className: "omgr-fieldset" }, h("legend", { text: t("importAcross") }),
      h("div", { className: "omgr-choices" }, ...units.map(({ name, count }) => {
        const input = h("input", { type: "radio", name: "omgr-import-across", value: name, "data-focus": `import-across:${name}`, on: { change: () => this.#flow.setUnit(name) } });
        input.checked = name === current;
        input.disabled = this.#flow.busy !== null;
        return h("label", { className: "omgr-choice" }, input, h("span", { text: t(`importAcross.${name}`, { count }) }));
      })));
  }

  /** 열 전체에 한 번만 답하면 되는 것은 셀마다 고치게 하지 않는다. */
  #questions() {
    const { t, columnsByKey } = this.#view;
    const { summary } = this.#flow;
    const ask = (text, answers) => h("div", { className: "omgr-import-ask" }, h("span", { text }), ...answers);
    const dates = summary.errors.filter(({ code, key }) => code === "DATE_AMBIGUOUS" && key).map(({ key, count }) =>
      ask(t("importDateOrder", { title: columnsByKey.get(key).title, count }), ["mdy", "dmy"].map((order) => button(t(`dateOrder.${order}`), () => this.#flow.answer(key, { order })))));
    const exact = summary.advice.filter(({ code }) => code === "exact").map(({ key }) =>
      ask(t("importExact", { title: columnsByKey.get(key).title }), [button(t("importKeepText"), () => this.#flow.answer(key, { exact: true }))]));
    const derived = summary.derived > 0 ? [ask(t("importTotalsOut", { count: summary.derived }), [])] : [];
    return [...derived, ...dates, ...exact];
  }

  #rows({ actions = true } = {}) {
    const { t } = this.#view;
    const { rows, columns, files } = this.#flow;
    if (rows.length === 0) return h("p", { className: "omgr-import-hint", text: t("importNoRows") });
    const many = files.length > 1;
    const heads = [many && t("importFile"), actions && t("importRow"), t("importStateTitle"), ...columns.map(({ title }) => title), actions && ""].filter((text) => text !== false);
    return h("div", { className: "omgr-import-scroll", tabindex: "0", role: "region", "aria-label": t("importStep.review") },
      h("table", { className: "omgr-import-table" },
        h("thead", {}, h("tr", {}, ...heads.map((text) => (text === "" ? h("td") : h("th", { scope: "col", text }))))),
        h("tbody", {}, ...rows.map((row) => this.#row(row, { columns, many, actions })))));
  }

  #row(row, { columns, many, actions }) {
    const { t } = this.#view;
    const { index, file, number, state, excluded, applied = false, errors, cells } = row;
    const own = errors.filter(({ key }) => !key || !columns.some((column) => column.key === key));
    const name = applied ? "applied" : excluded ? "excluded" : state;
    const toggle = actions && index !== undefined && !applied && button(t(excluded ? "importRestore" : "importExclude"), () => {
      this.#touched = true;
      this.#flow.exclude(index, !excluded);
    });
    if (toggle) {
      toggle.dataset.focus = `exclude:${index}`;
      toggle.setAttribute("aria-label", t(excluded ? "importRestoreRow" : "importExcludeRow", { number }));
    }
    return h("tr", { "data-state": name },
      many && h("td", { text: file ?? "" }), actions && h("td", { className: "omgr-import-line", text: number === undefined ? "" : String(number) }),
      h("td", {}, h("span", { className: "omgr-import-badge", "data-state": name, text: t(`importState.${name}`) }), ...own.map((error) => h("div", { className: "omgr-error", text: this.#reason(error) }))),
      ...columns.map((column) => this.#cell(row, column, cells[column.key], actions && !excluded)), actions && h("td", {}, toggle || null));
  }

  #reason({ code, message, places = [] }) {
    const { t } = this.#view;
    const at = places.slice(0, 3).map(({ source, number }) => (this.#flow.files.length > 1 ? `${this.#flow.files[source]?.name ?? ""} ${number}` : String(number)));
    const text = message || t.optional(`cellError.${code}`) || t("cellError.INVALID");
    return at.length > 0 ? `${text} (${t("importPlaces", { rows: at.join(", ") })})` : text;
  }

  #cell({ index, number, cells }, column, cell, able) {
    const { t, cellContext } = this.#view;
    if (!cell) return h("td");
    const values = Object.fromEntries(Object.entries(cells).map(([key, { value }]) => [key, value]));
    const show = (value) => (isEmpty(value) ? t("importEmpty") : cellText({ ...column, format: typeof column.format === "function" ? null : column.format }, value, values, cellContext));
    const { value, raw, code, before, edited, kept, note } = cell;
    if (able && this.#flow.editable && index !== undefined && (code || edited)) {
      // 검사하는 동안 친 글자는 다시 그릴 때 옮겨 적는다. 옮겨 적은 글자에는 change가 오지 않으므로 떠날 때 견준다.
      let known = null;
      const commit = () => {
        if (this.#drawing || input.value === known) return;
        known = input.value;
        this.#touched = true;
        this.#flow.edit(index, column.key, known);
      };
      const input = h("input", {
        className: "omgr-input", type: "text", autocomplete: "off", "aria-label": `${column.title}, ${t("importRowNumber", { number })}`, "data-focus": `edit:${index}:${column.key}`,
        ...(code ? { "aria-invalid": "true" } : {}), value: isEmpty(value) ? (edited ? "" : raw ?? "") : String(value),
        on: {
          change: commit,
          blur: commit,
          keydown: (event) => { if (event.key === "Enter" && !event.isComposing) input.blur(); },
        },
      });
      known = input.value;
      return h("td", code ? { "data-error": "" } : {}, input, code && h("div", { className: "omgr-error", text: this.#reason(cell) }),
        code && raw !== undefined && edited && h("div", { className: "omgr-import-raw", text: t("importRaw", { text: raw }) }));
    }
    return h("td", { ...(["number", "date"].includes(column.type) && !code ? { "data-short": "" } : {}), ...(code ? { "data-error": "" } : {}), ...(before === undefined ? {} : { "data-changed": "" }), ...(kept ? { "data-off": "" } : {}) },
      before !== undefined && h("del", { text: show(before) }), before !== undefined && " → ",
      h("span", { text: code ? raw ?? "" : show(value) }),
      !code && raw !== undefined && note && h("div", { className: "omgr-import-raw", text: t("importRaw", { text: raw }) }),
      code && h("div", { className: "omgr-error", text: this.#reason(cell) }));
  }

  #pages() {
    const { t, options } = this.#view;
    const { counts, filter, from } = this.#flow;
    const total = filter === "all" ? counts.total : counts[filter] ?? 0;
    if (total <= REVIEW_ROWS) return null;
    const move = (name, to, able) => {
      const control = button(t(name), () => this.#flow.show(filter, to));
      control.disabled = !able;
      control.dataset.focus = name;
      return control;
    };
    const number = (value) => value.toLocaleString(options.locale);
    return h("div", { className: "omgr-export-actions" }, move("pagePrevious", Math.max(from - REVIEW_ROWS, 0), from > 0),
      h("span", { className: "omgr-import-hint", text: `${number(from + 1)}–${number(Math.min(from + REVIEW_ROWS, total))} / ${number(total)}` }), move("pageNext", from + REVIEW_ROWS, from + REVIEW_ROWS < total));
  }

  // ── 4. 지울 행의 확인과 결과 ────────────────────────────────────

  #confirm() {
    const { t } = this.#view;
    const { removed } = this.#flow.outcome;
    this.confirmBox = h("input", { type: "checkbox", "data-focus": "import-confirm", on: { change: () => this.#drawFoot() } });
    return [
      this.#heading(t("importConfirm", { count: removed })), h("p", { className: "omgr-export-warning", text: t("importConfirmHint") }),
      this.#rows({ actions: false }), this.#pages(),
      h("label", { className: "omgr-choice" }, this.confirmBox, h("span", { text: t("importConfirmCheck", { count: removed }) })),
    ];
  }

  /** 나눠 보내다 멈췄다. 무엇이 들어갔고 무엇이 남았는지 적는다. */
  #halted() {
    const { t } = this.#view;
    const { sending: { atomic, applied, rows, sent, unsure } } = this.#flow;
    const none = atomic || applied === 0;
    return [
      this.#heading(t("importHalted")),
      !(none && unsure) && h("p", { text: t(none ? "importHaltedNone" : "importHaltedSome", { total: rows, applied, left: rows - sent }) }),
      h("p", { className: "omgr-import-hint", text: t(unsure ? "importUnsure" : "importResumeHint") }),
    ].filter(Boolean);
  }

  #done() {
    const { t } = this.#view;
    const { result } = this.#flow;
    return [this.#heading(t(result.failed > 0 ? "importPartial" : "importDone")), h("p", { text: this.#resultText(result) })];
  }

  /** 여는 동안 권한이 사라지면 닫는다. */
  check() {
    if (this.isOpen && !this.#view.commands.connected("import")) {
      this.close({ force: true });
      this.#view.say(this.#view.t("accessChanged"));
    }
  }

  /** API로 연 창. 쓸 수 없으면 까닭을 던진다. */
  openWith(files) {
    if (!this.#view.commands.available("import")) throw new OmgrError("FEATURE_NOT_CONNECTED");
    if (!this.#view.commands.run("import", null, "api")) throw new OmgrError("ACCESS_DENIED");
    if (files.length > 0) this.open(files);
  }
}

/** 미리보기의 셀. 엔진은 종류와 값을 함께 준다. */
function sample(cell) {
  const value = cell?.text ?? cell?.value;
  return value === undefined || value === null ? "" : String(value);
}
