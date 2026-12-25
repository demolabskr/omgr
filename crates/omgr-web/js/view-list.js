// 보기 목록의 상태. DOM은 모른다. 저장소의 답은 모양을 확인한 뒤에만 쓴다.

import { codeOf, isAccessCode, OmgrError } from "./core.js";
import { readableSettings, trimSettings } from "./view-store.js";

export const VIEW_SCOPES = ["private", "group", "public", "common"];
export const VIEW_NAME_LIMIT = 60;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isKey = (value) => typeof value === "string" && value !== "";
const invalid = () => new OmgrError("RESPONSE_INVALID");

function infoOf(value) {
  if (!isObject(value)) throw invalid();
  const { id, name, scope, groups, owner, editable } = value;
  if (!isKey(id) || !isKey(name) || !VIEW_SCOPES.includes(scope) || typeof editable !== "boolean") throw invalid();
  if (groups !== undefined && groups !== null && !(Array.isArray(groups) && groups.every(isKey))) throw invalid();
  if (owner !== undefined && owner !== null && typeof owner !== "string") throw invalid();
  return { id, name, scope, editable, ...(groups ? { groups: [...groups] } : {}), ...(owner ? { owner } : {}) };
}

function listOf(value) {
  if (!isObject(value) || !Array.isArray(value.views)) throw invalid();
  const views = value.views.map(infoOf);
  const { defaultId } = value;
  if (defaultId !== null && !isKey(defaultId)) throw invalid();
  if (new Set(views.map(({ id }) => id)).size !== views.length) throw invalid();
  return { views, defaultId: views.some(({ id }) => id === defaultId) ? defaultId : null };
}

function readOf(value) {
  if (!isObject(value) || !isObject(value.settings)) throw invalid();
  return { view: infoOf(value.view), settings: value.settings, blocked: value.blocked === true };
}

export class ViewList {
  #store;
  #scopes;
  #share;
  /** 권한이 바뀔 때마다 올라간다. */
  #epoch = 0;
  #save;
  #changed;
  #failed;
  #blocked;
  /** 종류별로 마지막 요청만 남긴다. */
  #running = new Map();
  /** 읽는 중인 보기의 id */
  #reading = null;
  /** 목록을 받은 적이 있는지 */
  loaded = false;
  /** 마지막으로 보낸 목록 요청 */
  latest = null;
  #last = null;
  #disposed = false;
  /** 보기를 적용할 때마다 오른다. 먼저 보낸 저장의 답이 그 뒤에 고른 보기를 바꾸지 않게 한다. */
  #turn = 0;

  views = [];
  defaultId = null;
  currentId = null;
  error = null;
  /** 실패해 다시 시도할 수 있는 동작: { name, id?, input? } */
  failedAction = null;

  constructor({ store, scopes = ["private"], save = {}, changed = () => {}, failed = () => {}, blocked = () => false, share = () => true }) {
    this.#store = store;
    this.#scopes = scopes;
    this.#save = save;
    this.#changed = changed;
    this.#failed = failed;
    this.#blocked = blocked;
    this.#share = share;
  }

  get busy() {
    return this.#running.size > 0;
  }

  /** 저장하는 사이 원본이 바뀌었으면 그 보기의 id */
  get conflict() {
    return this.error?.code === "CONFLICT" ? { id: this.failedAction?.id ?? null } : null;
  }

  get current() {
    return this.find(this.currentId);
  }

  /** 새로 저장할 때 고를 수 있는 범위. 함께 쓸 권한이 없으면 개인뿐이다. */
  get scopes() {
    return this.#share() ? this.#scopes : ["private"];
  }

  /** 여럿이 쓰는 보기를 고치면 다른 사람의 화면이 바뀌므로 함께 쓸 권한이 있어야 한다. */
  canEdit(view) {
    return Boolean(view?.editable) && (view.scope === "private" || this.#share());
  }

  find(id) {
    return this.views.find((view) => view.id === id) ?? null;
  }

  /** `blocked()`가 참이면 지금 조건은 볼 수 없는 것을 뺀 나머지다. 저장하면 원래보다 넓은 보기가 된다. */
  #refuseBlocked() {
    if (this.#save.query !== false && this.#blocked()) this.#refuse("QUERY_INVALID");
  }

  /**
   * 요청 하나를 실행한다. 새 요청에 밀렸거나 목록을 버렸으면 답을 버리고 null을 돌려준다.
   * `done`은 확인한 답을 상태에 반영하고, 던지면 실패로 다룬다.
   */
  async #run(slot, action, ask, done, lost = () => false, { quiet = false, allowed = () => true } = {}) {
    this.#running.get(slot)?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    this.#running.set(slot, controller);
    if (!quiet) {
      this.error = null;
      this.failedAction = null;
    }
    this.#changed();
    try {
      const answer = await ask({ signal });
      if (signal.aborted) return null;
      const result = done(answer);
      this.#running.delete(slot);
      if (!quiet) this.#last = null;
      this.#changed();
      return result;
    } catch (thrown) {
      if (signal.aborted) return null;
      this.#running.delete(slot);
      const code = codeOf(thrown);
      const error = thrown instanceof OmgrError ? thrown : new OmgrError(code, null, { cause: thrown });
      // 로그인이 풀렸거나 목록을 볼 수 없게 됐으면 다른 요청의 늦은 답도 받지 않고 이름을 남기지 않는다.
      if (code === "SESSION_EXPIRED" || (slot === "list" && isAccessCode(code))) {
        this.#abort();
        this.#empty();
      }
      this.error = error;
      if (!lost(code)) {
        this.failedAction = action;
        this.#last = { allowed, run: () => this.#run(slot, action, ask, done, lost, { allowed }) };
      }
      this.#failed(error);
      this.#changed();
      throw error;
    }
  }

  /** 마지막으로 실패한 요청을 다시 보낸다. 이름이 겹치거나 원본이 바뀐 실패에는 쓰지 않는다. */
  async retry() {
    const last = this.#last;
    if (!last || this.#disposed || ["CONFLICT", "VIEW_NAME_TAKEN"].includes(this.error?.code)) return null;
    // 실패한 뒤에 고치거나 함께 쓸 권한을 잃었을 수 있다.
    if (!last.allowed()) this.#refuse("ACCESS_DENIED");
    return last.run();
  }

  /** 요청 없이 알 수 있는 거절 */
  #refuse(code, action = null) {
    this.error = new OmgrError(code);
    this.failedAction = action;
    this.#last = null;
    this.#changed();
    throw this.error;
  }

  /** `quiet`면 앞서 알린 오류를 남긴다. */
  async load({ quiet = false } = {}) {
    if (this.#disposed) return null;
    this.latest = this.#run("list", { name: "load" }, async (context) => this.#store.list(context), (answer) => {
      const { views, defaultId } = listOf(answer);
      // 보던 목록에서 사라진 보기의 늦은 답이 이름과 설정을 되살리지 않게 한다.
      if (this.find(this.#reading) && !views.some(({ id }) => id === this.#reading)) this.cancelRead();
      this.loaded = true;
      this.views = views;
      this.defaultId = defaultId;
      if (!this.find(this.currentId)) this.currentId = null;
      return true;
    }, undefined, { quiet });
    return this.latest;
  }

  /** 목록을 묻고 답을 기다리는 중인지 */
  get asking() {
    return this.#running.has("list");
  }

  /** 새 요청에 밀렸으면 마지막 요청의 답까지 기다린다. */
  async loadLatest() {
    let asked = null;
    let done = await this.load();
    while (done === null && this.latest !== asked) {
      asked = this.latest;
      done = await asked;
    }
    return done;
  }

  /** 적용할 보기를 읽는다. 저장을 끈 항목은 뺀다. `use`가 던지면 쓸 수 없는 보기로 보고 앞선 보기를 그대로 둔다. */
  async read(id, use = () => {}) {
    if (this.#disposed) return null;
    this.#reading = id;
    return this.#run("read", { name: "read", id }, async (context) => this.#store.read({ id }, context), (answer) => {
      const { view, settings, blocked } = readOf(answer);
      if (view.id !== id || !readableSettings(settings, this.#save)) throw invalid();
      const found = { view, settings: trimSettings(settings, this.#save), blocked };
      const before = [this.views, this.currentId];
      this.#put(view);
      this.currentId = id;
      try {
        use(found);
      } catch (error) {
        [this.views, this.currentId] = before;
        throw error instanceof OmgrError ? invalid() : error;
      }
      this.#turn += 1;
      return found;
    }, (code) => {
      if (code !== "ACCESS_DENIED") return false;
      this.#drop(id);
      return true;
    });
  }

  /** 권한이 바뀌었다. 보낸 저장은 서버에서 끝날 수 있으므로 답을 받은 뒤 목록을 다시 확인한다. */
  recheck() {
    this.#epoch += 1;
    this.cancelRead();
  }

  /** 읽던 보기를 기다리지 않는다. */
  cancelRead() {
    if (!this.#running.has("read")) return;
    this.#running.get("read").abort();
    this.#running.delete("read");
    this.#changed();
  }

  #empty() {
    this.loaded = false;
    this.views = [];
    this.defaultId = null;
    this.currentId = null;
  }

  /** 표의 조회 권한을 잃었을 때 부른다. */
  clear() {
    this.#abort();
    this.#empty();
    this.error = null;
    this.failedAction = null;
    this.#last = null;
    this.#changed();
  }

  #put(view) {
    const at = this.views.findIndex(({ id }) => id === view.id);
    this.views = at < 0 ? [...this.views, view] : this.views.with(at, view);
  }

  #drop(id) {
    this.views = this.views.filter((view) => view.id !== id);
    if (this.defaultId === id) this.defaultId = null;
    if (this.currentId === id) this.currentId = null;
  }

  /** 저장은 한 번에 하나만 보낸다. 보낸 저장은 취소해도 서버에서 끝날 수 있다. */
  async #write(action, ask, done, allowed) {
    if (this.#disposed || this.#running.has("write")) return null;
    const epoch = this.#epoch;
    return this.#run("write", action, ask, (answer) => {
      const result = done(answer);
      // 저장하기 전에 물은 목록에는 이번 변경이 없을 수 있다.
      if (this.#running.has("list") || epoch !== this.#epoch) queueMicrotask(() => this.load().catch(() => {}));
      return result;
    }, (code) => {
      if (code !== "ACCESS_DENIED") return false;
      // 고칠 권한만 잃었는지 볼 수도 없게 됐는지는 목록을 다시 받아야 안다.
      if (action.id) this.#drop(action.id);
      queueMicrotask(() => this.load({ quiet: true }).catch(() => {}));
      return true;
    }, { allowed });
  }

  /** 저장을 보낸 뒤 다른 보기를 고르지 않았으면 그 보기를 지금 보기로 삼는다. */
  #keepTurn() {
    const turn = this.#turn;
    return (id) => {
      if (this.#turn === turn) this.currentId = id;
    };
  }

  #name(name, scope, groups, except, action) {
    const text = typeof name === "string" ? name.trim() : "";
    const { length } = [...text];
    if (length < 1 || length > VIEW_NAME_LIMIT) this.#refuse("VIEW_NAME_INVALID", action);
    const taken = this.views.some((view) => view.id !== except && view.scope === scope && view.name === text
      && (scope !== "group" || (view.groups ?? []).some((group) => groups?.includes(group))));
    if (taken) this.#refuse("VIEW_NAME_TAKEN", action);
    return text;
  }

  #editable(id) {
    const view = this.find(id);
    if (!this.canEdit(view)) this.#refuse("ACCESS_DENIED");
    return view;
  }

  #send(view, settings, context) {
    const { id, name, scope, groups } = view;
    const trimmed = trimSettings(settings, this.#save, { shared: scope !== "private" });
    return this.#store.save({ id, name, scope, ...(scope === "group" ? { groups } : {}), settings: trimmed }, context);
  }

  async saveAs({ name, scope = "private", groups }, settings) {
    if (this.#disposed) return null;
    this.#refuseBlocked();
    if (!this.#scopes.includes(scope)) this.#refuse("FEATURE_NOT_CONNECTED");
    if (!this.scopes.includes(scope)) this.#refuse("ACCESS_DENIED");
    const action = { name: "saveAs", input: { name, scope, groups } };
    if (scope === "group" && !(groups?.length > 0)) this.#refuse("VIEW_GROUP_REQUIRED", action);
    const view = { id: null, name: this.#name(name, scope, groups, null, action), scope, groups };
    const kept = structuredClone(settings);
    const use = this.#keepTurn();
    return this.#write(action, async (context) => this.#send(view, kept, context), (answer) => {
      const saved = infoOf(answer);
      this.#put(saved);
      use(saved.id);
      return saved;
    }, () => this.scopes.includes(scope));
  }

  /** `force`는 충돌을 확인한 사용자가 덮어쓸 때다. 원본을 다시 읽어 저장소가 최신 판을 알게 한다. */
  async overwrite(id, settings, { force = false } = {}) {
    if (this.#disposed) return null;
    const view = this.#editable(id);
    this.#refuseBlocked();
    const kept = structuredClone(settings);
    const use = this.#keepTurn();
    return this.#write({ name: "overwrite", id }, async (context) => {
      const latest = force ? readOf(await this.#store.read({ id }, context)).view : view;
      context.signal.throwIfAborted();
      // 읽는 사이 함께 쓸 권한을 잃었을 수 있다.
      if (!this.canEdit(latest)) throw new OmgrError("ACCESS_DENIED");
      return this.#send(latest, kept, context);
    }, (answer) => {
      const saved = infoOf(answer);
      this.#put(saved);
      use(saved.id);
      return saved;
    }, () => this.canEdit(this.find(id)));
  }

  async rename(id, name) {
    if (this.#disposed) return null;
    const view = this.#editable(id);
    const action = { name: "rename", id };
    const text = this.#name(name, view.scope, view.groups, id, action);
    return this.#write(action, async (context) => {
      const { view: latest, settings, blocked } = readOf(await this.#store.read({ id }, context));
      context.signal.throwIfAborted();
      // 볼 수 없는 조건을 뺀 설정을 다시 저장하면 그 조건을 잃는다.
      if (blocked || !this.canEdit(latest)) throw new OmgrError("ACCESS_DENIED");
      return this.#send({ ...latest, name: text }, settings, context);
    }, (answer) => {
      const saved = infoOf(answer);
      this.#put(saved);
      return saved;
    }, () => this.canEdit(this.find(id)));
  }

  async remove(id) {
    if (this.#disposed) return null;
    this.#editable(id);
    return this.#write({ name: "remove", id }, async (context) => this.#store.remove({ id }, context), () => {
      this.#drop(id);
      return true;
    }, () => this.canEdit(this.find(id)));
  }

  /** `id`가 null이면 지정을 푼다. 남이 만든 보기도 내 기본 보기가 될 수 있다. */
  async setDefault(id) {
    if (this.#disposed) return null;
    const done = await this.#write({ name: "setDefault", id }, async (context) => this.#store.setDefault({ id }, context), () => {
      this.defaultId = id;
      return true;
    });
    // 지정을 풀면 서버의 공통 기본값이 다시 드러날 수 있다.
    if (done && id === null) await this.load().catch(() => {});
    return done;
  }

  #abort() {
    for (const controller of this.#running.values()) controller.abort();
    this.#running.clear();
  }

  dispose() {
    this.#disposed = true;
    this.#abort();
    this.#empty();
    this.#last = null;
  }
}
