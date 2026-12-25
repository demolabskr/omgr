// 저장한 보기 목록. 상태는 ViewList가 갖고 여기서는 그리기와 입력만 맡는다.

import { button, h, isUsable, mark } from "./dom.js";
import { VIEW_NAME_LIMIT, VIEW_SCOPES } from "./view-list.js";

let panels = 0;
/** 같은 요청을 다시 보내도 소용없는 실패 */
const NO_RETRY = new Set(["CONFLICT", "VIEW_NAME_TAKEN", "VIEW_NAME_INVALID", "VIEW_GROUP_REQUIRED", "VIEW_LIMIT", "VIEW_TOO_LARGE", "FEATURE_NOT_CONNECTED"]);

export class ViewPanel {
  #list;
  #actions;
  #dirty = false;
  #drawn = "";
  /** 새로 저장하는 입력: { name, scope, groups } */
  #form = null;
  /** 이름을 바꾸는 입력: { id, name } */
  #renaming = null;
  /** 한 번 더 묻는 동작: "remove:<id>" 또는 "resetAll" */
  #asking = null;
  #disposed = false;
  /** 한 문서에 표가 둘이어도 선택 묶음이 섞이지 않게 한다. */
  #id = (panels += 1);

  /**
   * `apply(id)`, `saveAs({ name, scope, groups })`, `overwrite(id, { force })`는 표의 현재 설정을 아는 화면이 준다.
   * `resets`는 { columns, query, all }이고 없는 것은 보이지 않는다. `groups`는 새로 저장할 때 고르는 값이다.
   */
  constructor(list, { t, apply, saveAs, overwrite, resets = {}, groups = [] }) {
    this.#list = list;
    this.#actions = { t, apply, saveAs, overwrite, resets, groups };
    this.element = h("div", { className: "omgr-views omgr-wait", role: "group", "aria-label": t("views"), tabindex: "-1" });
  }

  render({ dirty = false } = {}) {
    this.#dirty = dirty;
    this.#draw();
  }

  /** 권한을 잃으면 쓰던 이름과 묻던 동작도 잊는다. */
  forget() {
    this.#form = null;
    this.#renaming = null;
    this.#asking = null;
    this.#dirty = false;
    this.#draw();
  }

  focus() {
    const first = [...this.element.querySelectorAll("[data-focus]")].find(isUsable);
    (first ?? this.element).focus();
  }

  dispose() {
    this.#disposed = true;
    this.element.replaceChildren();
  }

  #draw(focus) {
    if (this.#disposed) return;
    const list = this.#list;
    // 볼 수 없게 된 보기에서 가져온 이름은 남기지 않는다.
    if (this.#form?.source && !list.find(this.#form.source)) this.#form = null;
    if (this.#renaming && !list.canEdit(list.find(this.#renaming.id))) this.#renaming = null;
    // 입력 중인 글자는 넣지 않는다. 다시 만들면 한글 조합이 끊긴다.
    const drawn = JSON.stringify([
      list.views, list.scopes, list.defaultId, list.currentId, list.busy, list.error?.code, list.failedAction, this.#dirty,
      this.#form && [this.#form.scope, this.#form.groups], this.#renaming?.id, this.#asking,
    ]);
    const active = this.element.getRootNode().activeElement;
    const inside = active !== null && this.element.contains(active);
    mark(this.element, "aria-busy", list.busy);
    if (drawn !== this.#drawn) {
      this.#drawn = drawn;
      const name = focus ?? (inside ? active.dataset.focus : undefined);
      const caret = inside && active.type === "text" ? [active.selectionStart, active.selectionEnd] : null;
      this.element.replaceChildren(...this.#parts());
      if (inside || focus) this.#restore(name, caret);
    } else if (focus) {
      this.#restore(focus);
    }
  }

  #restore(name, caret = null) {
    const found = [...this.element.querySelectorAll("[data-focus]")].find((element) => element.dataset.focus === name);
    const target = found && isUsable(found) ? found : this.element;
    target.focus();
    if (caret && target.type === "text") target.setSelectionRange(...caret);
  }

  #button(text, focus, run, { label, busy = false, className } = {}) {
    const element = button(text, run, className);
    element.dataset.focus = focus;
    if (label) element.setAttribute("aria-label", label);
    // 꺼진 단추는 초점을 잃으므로 눌러도 실행하지 않는 것으로 알린다.
    if (busy && this.#list.busy) element.setAttribute("aria-disabled", "true");
    return element;
  }

  /** 실패 안내는 목록의 상태가 보이므로 여기서는 거절만 삼키고 성공했는지 돌려준다. */
  async #act(run) {
    if (this.#list.busy) return false;
    try {
      await run();
      return !this.#list.error;
    } catch {
      return false;
    } finally {
      this.#draw();
    }
  }

  #parts() {
    const { t, resets } = this.#actions;
    const list = this.#list;
    const current = list.current;
    const now = h("p", { className: "omgr-views-now" },
      h("span", { text: current ? t("viewCurrent", { name: current.name }) : t("viewNone") }));
    if (current && this.#dirty) now.append(h("span", { className: "omgr-views-badge omgr-views-dirty", text: t("viewDirty") }));
    const parts = [now];
    if (list.error) parts.push(this.#problem());
    if (this.#form) parts.push(this.#saveForm());
    else parts.push(h("div", { className: "omgr-views-actions" }, this.#button(t("viewSaveNew"), "new", () => this.#openForm("new"), { busy: true })));
    for (const scope of VIEW_SCOPES) {
      const views = list.views.filter((view) => view.scope === scope);
      if (views.length === 0) continue;
      const title = t(`viewScope.${scope}`);
      parts.push(h("section", { className: "omgr-views-section", "aria-label": title },
        h("h3", { className: "omgr-settings-title", text: title }),
        h("ul", { className: "omgr-views-list" }, ...views.map((view) => this.#row(view)))));
    }
    if (list.views.length === 0 && !list.busy && !list.error) parts.push(h("p", { className: "omgr-views-note", text: t("viewEmpty") }));
    if (list.busy) parts.push(h("p", { className: "omgr-views-note", role: "status", text: t("viewBusy") }));
    if (resets.columns || resets.query || resets.all) parts.push(this.#resets());
    return parts;
  }

  #problem() {
    const { t } = this.#actions;
    const list = this.#list;
    const { code } = list.error;
    const actions = [];
    const action = list.failedAction;
    if (list.conflict?.id) {
      const { id } = list.conflict;
      if (action?.name === "overwrite") {
        actions.push(this.#button(t("viewOverwrite"), "conflict:overwrite", () => this.#act(() => this.#actions.overwrite(id, { force: true })), { busy: true }));
      }
      actions.push(this.#button(t("viewSaveAsNew"), "conflict:new", () => this.#openForm("conflict:new"), { busy: true }));
    } else if (action && !NO_RETRY.has(code)) {
      actions.push(this.#button(t("retry"), "retry", () => this.#retry(action), { busy: true }));
    }
    return h("div", { className: "omgr-views-problem" },
      h("p", { role: "alert", text: t.error(code) }),
      ...(actions.length > 0 ? [h("div", { className: "omgr-views-actions" }, ...actions)] : []));
  }

  /** 화면이 맡은 동작은 화면에 다시 시켜 지금 설정과 뒤처리가 빠지지 않게 한다. */
  async #retry({ name, id, input }) {
    const done = await this.#act(() => {
      if (name === "read") return this.#actions.apply(id);
      if (name === "saveAs") return this.#actions.saveAs(input);
      if (name === "overwrite") return this.#actions.overwrite(id, { force: false });
      return this.#list.retry();
    });
    if (!done) return;
    if (name === "saveAs") this.#form = null;
    if (name === "rename") this.#renaming = null;
    this.#draw();
  }

  #openForm(from, name = "", source = null) {
    this.#form = { name, scope: this.#list.scopes[0] ?? "private", groups: [], from, source };
    this.#renaming = null;
    this.#asking = null;
    this.#draw("form:name");
  }

  #closeForm() {
    const { from } = this.#form;
    this.#form = null;
    this.#draw(from);
  }

  #nameInput(model, focus, label, submit, cancel) {
    const input = h("input", {
      type: "text", className: "omgr-input omgr-views-name-input", maxlength: String(VIEW_NAME_LIMIT), "aria-label": label, "data-focus": focus,
      on: {
        input: () => { model.name = input.value; },
        keydown: (event) => {
          if (event.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") {
            // 바깥의 패널까지 닫히지 않게 한다.
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        },
      },
    });
    input.value = model.name;
    return input;
  }

  #saveForm() {
    const { t, groups } = this.#actions;
    const { scopes } = this.#list;
    const form = this.#form;
    // 쓰는 사이 함께 쓸 권한을 잃었으면 개인 범위로 돌린다.
    if (!scopes.includes(form.scope)) form.scope = scopes[0];
    const submit = async () => {
      const { name, scope } = form;
      const done = await this.#act(() => this.#actions.saveAs({ name, scope, ...(scope === "group" ? { groups: [...form.groups] } : {}) }));
      if (done && this.#form === form) this.#closeForm();
    };
    const cancel = () => this.#closeForm();
    const parts = [h("label", { className: "omgr-views-field" }, h("span", { text: t("viewName") }),
      this.#nameInput(form, "form:name", t("viewName"), submit, cancel))];
    const choice = (type, name, value, text, checked, change) => {
      const input = h("input", { type, name, value, "data-focus": `form:${name}:${value}`, on: { change: () => { change(input.checked); this.#draw(); } } });
      input.checked = checked;
      return h("label", { className: "omgr-choice" }, input, h("span", { text }));
    };
    const set = (legend, ...children) => h("fieldset", { className: "omgr-fieldset" },
      h("legend", { text: legend }), h("div", { className: "omgr-choices" }, ...children));
    if (scopes.length > 1) {
      const name = `omgr-view-scope-${this.#id}`;
      parts.push(set(t("viewShare"), ...scopes.map((scope) =>
        choice("radio", name, scope, t(`viewScope.${scope}`), form.scope === scope, () => { form.scope = scope; }))));
    }
    if (form.scope === "group") {
      parts.push(set(t("viewGroups"), ...groups.map(({ value, label }) =>
        choice("checkbox", "group", value, label, form.groups.includes(value), (checked) => {
          form.groups = checked ? [...form.groups, value] : form.groups.filter((item) => item !== value);
        }))));
    }
    parts.push(h("div", { className: "omgr-views-actions" },
      this.#button(t("viewSave"), "form:save", submit, { busy: true, className: "omgr-button omgr-primary" }),
      this.#button(t("viewCancel"), "form:cancel", cancel)));
    return h("div", { className: "omgr-views-form", role: "group", "aria-label": t("viewSaveNew") }, ...parts);
  }

  #row(view) {
    const { t } = this.#actions;
    const list = this.#list;
    const { id, name } = view;
    const editable = this.#list.canEdit(view);
    if (this.#renaming?.id === id) return this.#renameRow(view);
    const isDefault = list.defaultId === id;
    const title = this.#button(name, `apply:${id}`, () => this.#act(() => this.#actions.apply(id)), {
      label: t("viewApply", { name }), busy: true, className: "omgr-button omgr-views-title",
    });
    if (list.currentId === id) title.setAttribute("aria-current", "true");
    const head = h("div", { className: "omgr-views-head" }, title);
    if (isDefault) head.append(h("span", { className: "omgr-views-badge", text: t("viewDefault") }));
    const actions = h("div", { className: "omgr-views-actions" });
    const add = (kind, text, run, label) => actions.append(this.#button(text, `${kind}:${id}`, run, { label, busy: true }));
    if (this.#asking === `remove:${id}`) {
      actions.append(h("span", { text: t("viewRemoveAsk") }));
      add("confirm", t("viewRemove"), () => this.#remove(id), t("viewRemoveNamed", { name }));
      add("keep", t("viewCancel"), () => {
        this.#asking = null;
        this.#draw(`remove:${id}`);
      });
    } else if (editable) {
      add("overwrite", t("viewOverwrite"), () => this.#act(() => this.#actions.overwrite(id, { force: false })), t("viewOverwriteNamed", { name }));
      add("rename", t("viewRename"), () => {
        this.#renaming = { id, name };
        this.#form = null;
        this.#asking = null;
        this.#draw(`rename-input:${id}`);
      }, t("viewRenameNamed", { name }));
      add("default", t(isDefault ? "viewDefaultOff" : "viewDefaultOn"),
        () => this.#act(() => list.setDefault(isDefault ? null : id)), t(isDefault ? "viewDefaultOffNamed" : "viewDefaultOnNamed", { name }));
      add("remove", t("viewRemove"), () => {
        this.#asking = `remove:${id}`;
        this.#draw(`keep:${id}`);
      }, t("viewRemoveNamed", { name }));
    } else {
      // 보던 화면이 아니면 먼저 적용해 저장하는 것이 그 보기의 설정이 되게 한다.
      add("copy", t("viewCopy"), async () => {
        if (list.currentId !== id && !(await this.#act(() => this.#actions.apply(id)))) return;
        if (list.currentId === id) this.#openForm(`copy:${id}`, name, id);
      }, t("viewCopyNamed", { name }));
    }
    return h("li", { className: "omgr-views-row" }, head, actions);
  }

  async #remove(id) {
    const done = await this.#act(() => this.#list.remove(id));
    this.#asking = null;
    this.#draw(done ? "new" : `remove:${id}`);
  }

  #renameRow({ id, name }) {
    const { t } = this.#actions;
    const model = this.#renaming;
    const cancel = () => {
      this.#renaming = null;
      this.#draw(`rename:${id}`);
    };
    const submit = async () => {
      const done = await this.#act(() => this.#list.rename(id, model.name));
      if (done && this.#renaming === model) cancel();
    };
    return h("li", { className: "omgr-views-row" },
      this.#nameInput(model, `rename-input:${id}`, t("viewRenameNamed", { name }), submit, cancel),
      h("div", { className: "omgr-views-actions" },
        this.#button(t("viewSave"), `rename-save:${id}`, submit, { busy: true }),
        this.#button(t("viewCancel"), `rename-cancel:${id}`, cancel)));
  }

  #resets() {
    const { t, resets } = this.#actions;
    const actions = h("div", { className: "omgr-views-actions" });
    if (resets.columns) actions.append(this.#button(t("viewResetColumns"), "reset:columns", () => this.#act(resets.columns)));
    if (resets.query) actions.append(this.#button(t("resetConditions"), "reset:query", () => this.#act(resets.query)));
    const parts = [actions];
    if (resets.all && this.#asking === "resetAll") {
      const close = () => {
        this.#asking = null;
        this.#draw("reset:all");
      };
      parts.push(h("p", { text: t("viewResetAllAsk") }), h("div", { className: "omgr-views-actions" },
        this.#button(t("viewResetAllDo"), "reset:confirm", async () => {
          await this.#act(resets.all);
          close();
        }),
        this.#button(t("viewCancel"), "reset:keep", close)));
    } else if (resets.all) {
      actions.append(this.#button(t("viewResetAll"), "reset:all", () => {
        this.#asking = "resetAll";
        this.#draw("reset:keep");
      }));
    }
    return h("div", { className: "omgr-views-resets", role: "group", "aria-label": t("viewResets") }, ...parts);
  }
}
