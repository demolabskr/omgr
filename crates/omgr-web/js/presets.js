// 인쇄와 파일의 설정에 이름을 붙여 두고 다시 쓴다. 보기와 달리 화면의 열, 조건과 테마는 건드리지 않는다.
// 행의 값, 내보내는 이유와 미리보기는 담지 않는다.

import { codeOf, OmgrError, randomKey } from "./core.js";
import { button, h, saveBlob, setText } from "./dom.js";

/** 프리셋을 옮기는 파일의 이름과 판 */
const FORMAT = "omgr-preset";
const VERSION = 1;
export const PRESET_KINDS = Object.freeze(["print", "export"]);
const NAME_LIMIT = 100;
const FILE_LIMIT = 256 * 1024;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
const isKeys = (value) => Array.isArray(value) && value.every((key) => typeof key === "string" && key !== "");

/** 저장소나 파일에서 받은 프리셋을 확인한다. 이 판이 모르는 것은 반쯤 읽지 않고 거절한다. */
export function readPreset(given, kind) {
  if (!isObject(given) || !isText(given.name) || !isObject(given.settings) || (given.kind !== undefined && !PRESET_KINDS.includes(given.kind))) throw new OmgrError("PRESET_INVALID");
  if (given.kind !== undefined && given.kind !== kind) throw new OmgrError("PRESET_OTHER_KIND");
  if (!Number.isSafeInteger(given.version) || given.version < 1) throw new OmgrError("PRESET_INVALID");
  if (given.version > VERSION) throw new OmgrError("PRESET_NEWER");
  const { known = [], chosen = [] } = isObject(given.columns) ? given.columns : {};
  if (!isKeys(known) || !isKeys(chosen)) throw new OmgrError("PRESET_INVALID");
  return { name: given.name.trim().slice(0, NAME_LIMIT), version: given.version, columns: { known: [...known], chosen: [...chosen] }, settings: structuredClone(given.settings) };
}

/** 저장한 뒤에 바뀐 열을 견준다. 없어진 열은 빼고 새로 생긴 열은 `usual`에 있을 때만 고른다. */
export function matchColumns({ known, chosen }, now, usual) {
  const able = new Set(now);
  const seen = new Set(known);
  const added = now.filter((key) => !seen.has(key));
  const lost = chosen.filter((key) => !able.has(key)).length;
  const picked = new Set([...chosen, ...added.filter((key) => usual.includes(key))]);
  return { columns: now.filter((key) => picked.has(key)), lost, added: known.length === 0 ? 0 : added.length };
}

/** 이 기기의 개인 프리셋. `PresetStore`와 같은 모양이다. */
export class LocalPresetStore {
  #key;

  constructor({ user, menu } = {}) {
    if (!isText(user) || !isText(menu)) throw new OmgrError("OPTION_INVALID", "storage");
    this.#key = `omgr:1:presets:${encodeURIComponent(user)}:${encodeURIComponent(menu)}`;
  }

  /** 읽지 못하면 비었다고 보지 않는다. 그 위에 쓰면 저장해 둔 것을 잃는다. */
  #read() {
    try {
      const list = JSON.parse(globalThis.localStorage.getItem(this.#key) ?? "[]");
      if (!Array.isArray(list)) throw new TypeError("presets");
      return list;
    } catch (error) {
      throw new OmgrError("STORAGE_FAILED", null, { cause: error });
    }
  }

  #write(list) {
    try {
      globalThis.localStorage.setItem(this.#key, JSON.stringify(list));
    } catch (error) {
      throw new OmgrError("STORAGE_FAILED", null, { cause: error });
    }
  }

  async list({ kind }) {
    return { presets: this.#read().filter((item) => item?.kind === kind).map((item) => ({ ...item, scope: "private", editable: true })) };
  }

  async save({ id, revision, scope, ...preset }) {
    if (scope !== "private") throw new OmgrError("FEATURE_NOT_CONNECTED");
    const list = this.#read();
    const at = list.findIndex((item) => item?.id === id);
    // 다른 창에서 지운 것을 되살리거나 고친 것을 덮어쓰지 않는다.
    if (id !== null && (at < 0 || list[at].revision !== revision)) throw new OmgrError("CONFLICT");
    const saved = { ...preset, id: id ?? `local-${randomKey()}`, revision: randomKey() };
    if (at < 0) list.push(saved);
    else list[at] = saved;
    this.#write(list);
    return { ...saved, scope, editable: true };
  }

  async remove({ id }) {
    this.#write(this.#read().filter((item) => item?.id !== id));
  }
}

/** 설정 창의 맨 위에 놓는 고르는 줄과 관리하는 칸 */
export class PresetBar {
  #view;
  #kind;
  #take;
  #give;
  #list = [];
  #current = null;
  #controller = new AbortController();
  #sure = false;
  #busy = false;
  /** 고른 프리셋을 그대로 쓰는지 견줄 글자 */
  #applied = null;

  /**
   * `take()`는 지금의 `{ settings, columns: { known, chosen } }`를 준다.
   * `give(preset)`은 프리셋을, null이면 처음 값을 쓰고 `{ lost, added }`를 돌려준다.
   */
  constructor(view, kind, { take, give }) {
    this.#view = view;
    this.#kind = kind;
    this.#take = take;
    this.#give = give;
    this.#build();
  }

  get #options() {
    return this.#view.options.presets;
  }

  #build() {
    const { t } = this.#view;
    this.select = h("select", { className: "omgr-input", "data-focus": "preset", on: { change: () => this.#pick(this.select.value) } });
    this.name = h("input", {
      className: "omgr-input", type: "text", maxlength: String(NAME_LIMIT), autocomplete: "off", "data-focus": "preset-name",
      on: { keydown: (event) => {
        if (event.key !== "Enter" || event.repeat || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        this.#save(null);
      } },
    });
    this.shared = h("input", { type: "checkbox", "data-focus": "preset-shared" });
    this.file = h("input", { type: "file", accept: ".json", hidden: "", on: { change: () => this.#open(this.file.files[0]) } });
    const make = (name, run) => {
      const control = button(t(name), run);
      control.dataset.focus = name;
      return control;
    };
    this.create = make("presetSaveNew", () => this.#save(null));
    this.update = make("presetSave", () => this.#save(this.#current));
    this.erase = make("presetRemove", () => this.#remove());
    this.erase.addEventListener("blur", () => {
      this.#sure = false;
      this.#draw();
    });
    this.status = h("p", { className: "omgr-preset-status", role: "status" });
    this.element = h("div", { className: "omgr-preset" }, h("label", { className: "omgr-field" }, h("span", { text: t("preset") }), this.select),
      h("details", { className: "omgr-export-more" }, h("summary", { "data-focus": "preset-manage", text: t("presetManage") }),
        h("label", { className: "omgr-field" }, h("span", { text: t("presetName") }), this.name),
        this.#options.scopes.includes("shared") && h("label", { className: "omgr-choice" }, this.shared, h("span", { text: t("presetShared") })),
        h("div", { className: "omgr-export-actions" }, this.create, this.update, this.erase),
        h("div", { className: "omgr-export-actions" }, make("presetToFile", () => this.#toFile()), make("presetFromFile", () => this.file.click()), this.file)), this.status);
    this.#draw();
  }

  /** 창을 열 때마다 목록을 다시 받는다. 못 받아도 설정은 고를 수 있다. */
  async load() {
    const { signal } = this.#controller;
    try {
      const answer = await this.#options.store.list({ kind: this.#kind }, { signal });
      if (signal.aborted) return;
      if (!Array.isArray(answer?.presets)) throw new OmgrError("RESPONSE_INVALID");
      this.#list = answer.presets.flatMap((item) => {
        try {
          if (!isText(item?.id)) throw new OmgrError("PRESET_INVALID");
          return [{ id: item.id, revision: item.revision, scope: item.scope === "shared" ? "shared" : "private", editable: item.editable !== false, ...readPreset(item, this.#kind) }];
        } catch (error) {
          this.#view.handlerFailed(error);
          return [];
        }
      });
      if (this.#current) this.#current = this.#list.find(({ id }) => id === this.#current.id) ?? null;
      this.#draw();
    } catch (error) {
      if (!signal.aborted) this.#fail(error);
    }
  }

  /** 권한이 바뀌면 앞서 받은 이름을 남기지 않는다. */
  dispose() {
    this.#controller.abort();
    this.#list = [];
    this.#current = null;
    this.element.remove();
  }

  #now() {
    const { columns, settings } = this.#take();
    return { version: VERSION, columns, settings };
  }

  /** 설정을 바꿀 때마다 불러 «바뀜»을 다시 적는다. */
  refresh() {
    this.#draw();
  }

  get #changed() {
    return this.#current !== null && JSON.stringify(this.#now()) !== this.#applied;
  }

  #draw() {
    const { t } = this.#view;
    const option = ({ id, name }) => h("option", { value: id, text: id === this.#current?.id && this.#changed ? t("presetChanged", { name }) : name });
    const group = (scope, label) => {
      const items = this.#list.filter((item) => item.scope === scope);
      return items.length > 0 && h("optgroup", { label: t(label) }, ...items.map(option));
    };
    // 고르는 도중에 목록을 갈면 펼친 목록이 닫힌다.
    const drawn = JSON.stringify([this.#list.map(({ id, name, scope }) => [id, name, scope]), this.#current?.id, this.#changed]);
    if (drawn !== this.select.dataset.drawn) {
      this.select.dataset.drawn = drawn;
      this.select.replaceChildren(...[h("option", { value: "", text: t("presetNone") }), group("private", "presetsPrivate"), group("shared", "presetsShared")].filter(Boolean));
      this.select.value = this.#current?.id ?? "";
    }
    const own = this.#current?.editable === true;
    this.update.disabled = !own || this.#busy;
    this.erase.disabled = !own || this.#busy;
    this.create.disabled = this.#busy;
    // 저장하는 사이에 다른 것을 고르면 이름과 설정이 어긋난다.
    this.select.disabled = this.#busy;
    setText(this.erase, t(this.#sure ? "presetRemoveSure" : "presetRemove"));
  }

  #say(text, failed = false) {
    setText(this.status, text);
    this.status.classList.toggle("omgr-error", failed);
  }

  #fail(error) {
    const { t } = this.#view;
    if (!(error instanceof OmgrError) && !error?.code) this.#view.handlerFailed(error);
    const code = codeOf(error);
    this.#say(code === "CONFLICT" ? t("presetConflict") : t.error(code), true);
  }

  #pick(id) {
    this.#sure = false;
    const preset = this.#list.find((item) => item.id === id) ?? null;
    this.#use(preset, preset);
  }

  /** `current`는 목록에 있는 것만 준다. 파일에서 읽은 것은 저장하기 전이라 null이다. */
  #use(preset, current) {
    const { t } = this.#view;
    try {
      const { lost = 0, added = 0 } = this.#give(preset) ?? {};
      this.#current = current;
      this.#applied = JSON.stringify(this.#now());
      this.name.value = preset?.name ?? "";
      this.shared.checked = current?.scope === "shared" && current.editable;
      this.#say([lost > 0 && t("presetLost", { count: lost }), added > 0 && t("presetAdded", { count: added })].filter(Boolean).join(" "));
    } catch (error) {
      this.#fail(error);
    }
    this.#draw();
  }

  async #work(run) {
    if (this.#busy) return;
    const { signal } = this.#controller;
    this.#busy = true;
    this.#draw();
    try {
      await run(signal);
    } catch (error) {
      if (!signal.aborted) this.#fail(error);
    }
    this.#busy = false;
    if (!signal.aborted) this.#draw();
  }

  /** `target`이 null이면 새로 만든다. 남의 것을 골라 새로 저장하면 복제한 것이다. */
  #save(target) {
    const { t } = this.#view;
    this.#sure = false;
    let name = this.name.value.trim();
    if (name === "") {
      this.#say(t("presetNeedsName"), true);
      this.name.focus();
      return undefined;
    }
    const scope = this.shared.checked ? "shared" : "private";
    // 같은 이름이 둘이면 고를 때 가릴 수 없다.
    if (this.#list.some((item) => item !== target && item.name === name && item.scope === scope)) name = this.#spare(name, scope);
    return this.#work(async (signal) => {
      const now = this.#now();
      const saved = await this.#options.store.save({ kind: this.#kind, id: target?.id ?? null, ...(target?.revision === undefined ? {} : { revision: target.revision }), name, scope, ...now }, { signal });
      if (signal.aborted) return;
      if (!isText(saved?.id)) throw new OmgrError("RESPONSE_INVALID");
      const item = { ...now, id: saved.id, revision: saved.revision, name, scope, editable: saved.editable !== false };
      this.#list = target ? this.#list.map((other) => (other === target ? item : other)) : [...this.#list, item];
      this.#current = item;
      this.#applied = JSON.stringify(now);
      this.name.value = name;
      this.#say(t("presetSaved", { name }));
    });
  }

  #spare(name, scope) {
    const used = new Set(this.#list.filter((item) => item.scope === scope).map((item) => item.name));
    let at = 2;
    while (used.has(`${name} (${at})`)) at += 1;
    return `${name} (${at})`;
  }

  /** 한 번 더 눌러야 지운다. 지금 고른 설정은 그대로 둔다. */
  #remove() {
    if (!this.#sure) {
      this.#sure = true;
      this.#draw();
      return undefined;
    }
    this.#sure = false;
    const target = this.#current;
    return this.#work(async (signal) => {
      await this.#options.store.remove({ kind: this.#kind, id: target.id }, { signal });
      if (signal.aborted) return;
      this.#list = this.#list.filter((item) => item !== target);
      this.#current = null;
      this.#say(this.#view.t("presetRemoved", { name: target.name }));
    });
  }

  // ── 파일로 옮기기 ─────────────────────────────────────────────

  #toFile() {
    const name = this.name.value.trim() || this.#view.t(`presetFile.${this.#kind}`);
    const text = JSON.stringify({ format: FORMAT, kind: this.#kind, name, ...this.#now() }, null, 2);
    saveBlob(new Blob([text], { type: "application/json" }), `${name.replace(/[\\/:*?"<>|]/g, "_")}.json`);
  }

  /** 바로 저장하지 않고 창에 채운다. 확인한 뒤 새로 저장할 수 있다. */
  #open(file) {
    this.file.value = "";
    if (!file) return undefined;
    return this.#work(async (signal) => {
      if (file.size > FILE_LIMIT) throw new OmgrError("PRESET_INVALID");
      let given;
      try {
        given = JSON.parse(await file.text());
      } catch {
        throw new OmgrError("PRESET_INVALID");
      }
      if (signal.aborted) return;
      if (given?.format !== FORMAT || given.kind === undefined) throw new OmgrError("PRESET_INVALID");
      const preset = readPreset(given, this.#kind);
      this.#use(preset, null);
      if (!this.status.classList.contains("omgr-error")) this.#say([this.#view.t("presetOpened", { name: preset.name }), this.status.textContent].filter(Boolean).join(" "));
    });
  }
}
