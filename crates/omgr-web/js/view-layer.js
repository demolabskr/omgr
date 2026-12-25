// 저장한 보기를 표에 잇는다. 목록의 상태는 ViewList가, 그리기는 ViewPanel이 맡는다.

import { codeOf, isAccessCode } from "./core.js";
import { button, h } from "./dom.js";
import { ViewList } from "./view-list.js";
import { ViewPanel } from "./view-panel.js";
import { applySettings, LocalViewStore, pickSettings, sameSettings } from "./view-store.js";

/** 처음 열 때 보기 목록을 이만큼 기다린 뒤에는 보기 없이 연다(ms). */
const PATIENCE = 3000;

export class ViewLayer {
  #view;
  /** 적용하거나 저장한 직후의 설정. 여기서 달라지면 «바뀜»이다. */
  #base = null;
  #settling = false;

  constructor(view) {
    const { views, storage } = view.options;
    this.#view = view;
    const ask = (kind, id, run) => this.#ask(kind, id, run);
    /** 지우기, 이름 바꾸기, 기본 지정과 다시 시도도 이벤트를 거친다. */
    class Asked extends ViewList {
      remove(id) {
        return ask("remove", id, () => super.remove(id));
      }

      setDefault(id) {
        return ask("default", id, () => super.setDefault(id));
      }

      rename(id, name) {
        return ask("save", id, () => super.rename(id, name));
      }

      retry() {
        const { name, id = null } = this.failedAction ?? {};
        const kind = { remove: "remove", setDefault: "default", rename: "save" }[name];
        return kind ? ask(kind, id, () => super.retry()) : super.retry();
      }
    }
    this.list = new Asked({
      store: views.store === "local" ? new LocalViewStore(storage) : views.store, scopes: views.scopes, save: views.save,
      changed: () => this.render(), blocked: () => view.snapshot?.status === "invalidQuery", share: () => view.snapshot?.can.share !== false,
      failed: (error) => {
        const code = codeOf(error);
        // 로그인이 풀렸으면 이미 받은 행도 볼 수 없다.
        if (code === "SESSION_EXPIRED" && !this.#denied) view.loseAccess(code, error?.requestId);
        else view.report(code, error?.requestId);
      },
    });
  }

  dispose() {
    this.panel?.dispose();
    this.list.dispose();
  }

  build() {
    const view = this.#view;
    const { t, options } = view;
    const { groups } = options.views;
    this.panel?.dispose();
    this.panel = new ViewPanel(this.list, {
      t, groups,
      apply: (id) => this.apply(id), saveAs: (input) => this.saveAs(input), overwrite: (id, given) => this.overwrite(id, given),
      resets: { columns: () => view.resetColumns(), query: () => view.reset(), all: () => view.resetAll() },
    });
    const close = button("×", () => view.windows.close("views"), "omgr-settings-close");
    close.setAttribute("aria-label", t("panelClose"));
    this.element = h("div", {
      className: "omgr-settings omgr-views-box", role: "dialog", "aria-label": t("views"), hidden: "", tabindex: "-1",
      on: { keydown: (event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        view.windows.close("views");
      } },
    }, h("div", { className: "omgr-settings-head" }, h("h2", { className: "omgr-settings-name", text: t("views") }), close), this.panel.element);
  }

  /** 표를 다시 세워도 고른 보기를 이어 간다. */
  reopen(list) {
    if (!list?.loaded) return;
    for (const name of ["loaded", "views", "defaultId", "currentId"]) this.list[name] = list[name];
    this.#settling = true;
  }

  get isOpen() {
    return !this.element.hidden;
  }

  show() {
    this.element.hidden = false;
    this.render();
    // 그룹에서 빠졌거나 다른 창에서 고쳤을 수 있어 열 때마다 다시 받는다. 오류는 목록이 보인다.
    if (!this.#denied) this.list.load().catch(() => {});
  }

  hide() {
    this.element.hidden = true;
  }

  focus() {
    this.panel.focus();
  }

  get #denied() {
    return this.#view.snapshot?.status === "denied";
  }

  /** 권한을 잃으면 이름도 남기지 않는다. */
  forget() {
    this.list.clear();
    this.panel?.forget();
    this.#settling = false;
    this.#base = null;
  }

  get #settings() {
    return pickSettings(this.#view.viewState(), this.#view.options.views.save);
  }

  get #dirty() {
    return this.list.currentId !== null && this.#base !== null && !sameSettings(this.#base, this.#settings);
  }

  render() {
    if (!this.panel || !this.#view.snapshot) return;
    // 응답을 받아야 볼 수 있는 열이 정해진다. 그때의 설정을 기준으로 삼는다.
    if (this.#settling && !["loading", "idle"].includes(this.#view.snapshot.status)) {
      this.#settling = false;
      this.#base = this.#settings;
    }
    const dirty = this.#dirty;
    if (this.isOpen) this.panel.render({ dirty });
    this.#view.bar?.mark("views", this.list.current ? this.#view.t(dirty ? "viewCurrentDirty" : "viewCurrent", { name: this.list.current.name }) : null);
  }

  /** `beforeView`에 묻고 실행한 뒤 `view`로 알린다. 거절하면 null이다. */
  #ask(kind, id, run, source = "user", wanted = undefined) {
    return new Promise((resolve, reject) => {
      this.#view.events.guard("beforeView", { source, kind, id }, () => {
        // 확인을 기다리는 사이 조회 권한을 잃었을 수 있다.
        if (this.#denied) {
          resolve(null);
          return;
        }
        const { audit } = this.#view;
        const scope = this.list.find(id)?.scope ?? wanted;
        Promise.resolve(run()).then((result) => {
          if (result && !this.#view.disposed) this.#view.events.emit("view", { source, kind, id: id ?? result?.id ?? null });
          if (result && kind !== "default") audit.record(`view.${kind}`, "done", { source, scope: result.scope ?? result.view?.scope ?? scope });
          resolve(result);
        }, (error) => {
          const code = codeOf(error);
          if (kind !== "default") audit.record(`view.${kind}`, isAccessCode(code) ? "denied" : "failed", { source, scope, code });
          reject(error);
        });
      }, { stop: () => resolve(null), dropped: () => resolve(null) });
    });
  }

  /** 보기를 적용하면 조건과 배치가 함께 바뀌므로 그 둘의 확인도 거친다. */
  #allowed(name, source) {
    return new Promise((resolve) => {
      const no = () => resolve(false);
      this.#view.events.guard(name, { source, kind: "view" }, () => resolve(true), { stop: no, dropped: no });
    });
  }

  /** 처음 연 때의 기본 보기. 목록이 늦거나 받지 못하면 보기 없이 연다. */
  async start() {
    let timer;
    let waiting = true;
    let failed = false;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve("late"), PATIENCE); });
    const opened = this.list.loadLatest().then(() => {
      const { defaultId } = this.list;
      return defaultId !== null && waiting && !this.#view.disposed && this.apply(defaultId, "api", () => waiting);
    }).catch(() => { failed = true; });
    const applied = await Promise.race([opened, late]);
    clearTimeout(timer);
    waiting = false;
    if (this.#view.disposed || applied === true || this.#denied) return;
    // 늦게 온 보기가 이미 연 화면을 바꾸지 않게 한다.
    this.list.cancelRead();
    this.#view.load();
    if (applied === "late" || failed) this.#view.say(this.#view.t("viewsUnavailable"));
  }

  #put({ settings, blocked }) {
    const view = this.#view;
    this.#settling = true;
    this.#base = null;
    view.applyState({ ...applySettings(view.fullState(), settings, view.options.views.save, view.initialSettings()), blocked });
  }

  /** `wanted`가 거짓이 되면 그만둔다. */
  async apply(id, source = "user", wanted = () => true) {
    if (this.#denied) return false;
    const usable = () => wanted() && !this.#view.disposed && !this.#denied;
    const done = await this.#ask("apply", id, async () => {
      if (!usable() || !(await this.#allowed("beforeQuery", source)) || !(await this.#allowed("beforeLayout", source)) || !usable()) return null;
      let used = false;
      const found = await this.list.read(id, (given) => {
        used = usable();
        if (used) this.#put(given);
      });
      return used ? found : null;
    }, source);
    return Boolean(done);
  }

  async #save(id, run, source, scope) {
    if (this.#denied) return null;
    let sent = null;
    const saved = await this.#ask("save", id, () => {
      sent = this.#settings;
      return run();
    }, source, scope);
    // 답을 기다리는 사이 바꾼 것은 저장하지 않은 것이다.
    if (saved && this.list.currentId === saved.id) this.#base = sent;
    this.render();
    return saved;
  }

  saveAs(input, source = "user") {
    return this.#save(null, () => this.list.saveAs(input, this.#picked(input.scope ?? "private")), source, input.scope ?? "private");
  }

  overwrite(id, given = {}) {
    return this.#save(id, () => this.list.overwrite(id, this.#picked(this.list.find(id)?.scope), given), "user");
  }

  /** 권한이 바뀌었다. 목록을 받았거나 기다리는 중이면 다시 묻는다. */
  recheck() {
    this.list.recheck();
    if (this.list.loaded || this.list.asking) this.list.load().catch(() => {});
  }

  /** 개인 설정을 처음으로 돌릴 때 지금 보기와 기본 지정을 푼다. 저장한 보기는 남는다. */
  reset() {
    this.list.currentId = null;
    this.#base = null;
    // 이미 전체 초기화를 확인했으므로 다시 묻지 않는다. 실패는 목록이 보인다. 목록을 받은 적이 없으면 지정이 있는지 모른다.
    if (!this.list.loaded || this.list.defaultId !== null) ViewList.prototype.setDefault.call(this.list, null).catch(() => {});
    this.render();
  }

  /** 여럿이 쓰는 보기에는 고정한 행의 키를 넣지 않는다. */
  #picked(scope) {
    return pickSettings(this.#view.viewState(), this.#view.options.views.save, { shared: scope !== "private" });
  }
}
