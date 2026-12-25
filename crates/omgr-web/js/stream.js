// 서버가 밀어 주는 변경을 표에 잇는 연결. 끊기면 간격을 늘려 다시 잇고, 이어 받을 수 없으면 표를 다시 조회한다.

import { OmgrError } from "./core.js";
import { STREAM, VIEW } from "./link.js";

const RETRY = { first: 1_000, longest: 30_000, factor: 2, spread: 0.2 };
/** 이만큼 이어져 있어야 제대로 이어진 것으로 보고 간격을 되돌린다. */
const SETTLED = 5_000;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isPlace = (value) => typeof value === "string" || Number.isFinite(value);

function check(condition, path) {
  if (!condition) throw new OmgrError("OPTION_INVALID", path);
}

function readOptions({ read = (message) => message, onError = () => {}, retry = {}, silence = null }) {
  check(typeof read === "function", "read");
  check(typeof onError === "function", "onError");
  check(isObject(retry), "retry");
  for (const name of Object.keys(retry)) check(Object.hasOwn(RETRY, name), `retry.${name}`);
  const { first, longest, factor, spread } = { ...RETRY, ...retry };
  check(first > 0 && Number.isFinite(first), "retry.first");
  check(longest >= first && Number.isFinite(longest), "retry.longest");
  check(factor >= 1 && Number.isFinite(factor), "retry.factor");
  check(spread >= 0 && spread < 1, "retry.spread");
  check(silence === null || (Number.isFinite(silence) && silence > 0), "silence");
  return { read, onError, retry: { first, longest, factor, spread }, silence };
}

/** `attempt`번째로 이어지지 않은 뒤에 기다릴 시간. 여럿이 한꺼번에 잇지 않도록 흩는다. */
export function waitFor(attempt, { first, longest, factor, spread }, chance = Math.random()) {
  const wait = Math.min(first * factor ** (attempt - 1), longest);
  return Math.round(wait * (1 + (chance * 2 - 1) * spread));
}

/** 받은 것을 규약의 모양으로 읽는다. 읽을 수 없으면 던진다. */
export function readMessage(data, read) {
  let given;
  try {
    given = read(typeof data === "string" ? JSON.parse(data) : data);
  } catch (error) {
    throw new OmgrError("RESPONSE_INVALID", null, { cause: error });
  }
  if (given === null || given === undefined) return null;
  const { id = null, position = null, after = null, changes = [], reset = false, access = false, locks = null, presence = null } = given;
  const fits = isObject(given) && Array.isArray(changes) && (id === null || typeof id === "string") && [position, after].every((place) => place === null || isPlace(place)) && (locks === null || Array.isArray(locks)) && (presence === null || isObject(presence));
  const known = ["id", "position", "after", "changes", "reset", "access", "locks", "presence"].some((name) => Object.hasOwn(given, name));
  if (!fits || !known) throw new OmgrError("RESPONSE_INVALID");
  return { id, position, after, changes, reset: reset === true, access: access === true, locks, presence };
}

class Stream {
  #grid;
  #open;
  #options;
  #close = null;
  #timer = null;
  #calm = null;
  #quiet = null;
  /** 지금 이음의 번호. 앞의 이음에서 늦게 온 것을 버린다. */
  #turn = 0;
  state = "connecting";
  position = null;
  attempts = 0;

  constructor(grid, open, options) {
    this.#grid = grid;
    this.#open = open;
    this.#options = options;
    grid[STREAM]?.stop();
    grid[STREAM] = this;
    document.addEventListener("visibilitychange", this.#onWake);
    globalThis.addEventListener("online", this.#onWake);
    this.#start();
  }

  get #view() {
    return this.#grid[VIEW]?.() ?? null;
  }

  #start() {
    this.#turn += 1;
    const turn = this.#turn;
    const mine = (run) => (...given) => { if (turn === this.#turn) run(...given); };
    this.state = "connecting";
    this.#listen();
    try {
      const close = this.#open({ position: this.position, ready: mine(() => this.#ready()), message: mine((data) => this.#message(data)), lost: mine(() => this.#lost()) });
      // 여는 함수 안에서 이미 끊겼으면 바로 치운다.
      if (turn === this.#turn) this.#close = close;
      else close?.();
    } catch (error) {
      if (turn !== this.#turn) return;
      this.#options.onError(error);
      this.#lost();
    }
  }

  #drop() {
    this.#turn += 1;
    for (const timer of [this.#timer, this.#calm, this.#quiet]) clearTimeout(timer);
    const close = this.#close;
    this.#close = null;
    close?.();
  }

  /** 오래 아무것도 오지 않으면 끊긴 것으로 본다. 반쯤 닫힌 연결은 브라우저가 알려 주지 않는다. */
  #listen() {
    const { silence } = this.#options;
    clearTimeout(this.#quiet);
    if (silence !== null) this.#quiet = setTimeout(() => this.#lost(), silence);
  }

  #ready() {
    if (this.state === "online") return;
    this.state = "online";
    this.#listen();
    this.#calm = setTimeout(() => { this.attempts = 0; }, SETTLED);
    const view = this.#view;
    const resumed = this.#options.resumes && this.position !== null;
    const before = view?.connection;
    this.#grid.setConnection("online", { resumed });
    // 표를 조회한 뒤 처음 이을 때까지의 변경은 어느 쪽에도 없다.
    if (!resumed && before === "online") view.refreshQuietly();
    // 새 연결은 내 자리를 모른다.
    view?.crowd?.resend();
  }

  #lost() {
    this.#drop();
    this.attempts += 1;
    this.state = "waiting";
    this.#grid.setConnection("reconnecting");
    this.#timer = setTimeout(() => this.#start(), waitFor(this.attempts, this.#options.retry));
  }

  /** 표를 다시 붙였다. 떼어 둔 동안의 변경과 지금의 잠금, 접속자를 다시 받는다. */
  rejoin() {
    this.#drop();
    this.#start();
  }

  #message(data) {
    // 표를 떼어 두었으면 받지 않은 것으로 둔다. 다시 붙이면 이 자리부터 이어 받는다.
    if (!this.#view) return;
    if (this.state !== "online") this.#ready();
    this.#listen();
    let note;
    try {
      note = readMessage(data, this.#options.read);
    } catch (error) {
      this.#options.onError(error);
      return;
    }
    if (!note) return;
    // 같은 메시지를 두 번 보내는 서버가 있다. 앞의 것은 자리가 어긋나도 빠진 것이 아니다.
    const again = !note.reset && ((note.after !== null && note.position !== null && note.position === this.position) || (note.id !== null && this.#view.live.knows(note.id)));
    const missed = note.reset || (!again && note.after !== null && this.position !== null && note.after !== this.position);
    if (note.position !== null && (!again || note.after === this.position)) this.position = note.position;
    try {
      // 권한을 잃은 값이 대기하던 변경과 함께 그려지지 않게 먼저 확인한다.
      if (note.access) this.#grid.recheckAccess();
      if (missed) this.#view?.live.resync();
      else if (!again && note.changes.length > 0) this.#apply(note);
      if (note.locks) this.#grid.setLocks(note.locks);
      if (note.presence) this.#grid.setPresence(note.presence);
    } catch (error) {
      this.#options.onError(error);
    }
  }

  /** 반영하지 못한 변경은 이어 받을 때 다시 오지 않으므로 표를 다시 조회한다. */
  #apply({ changes, id }) {
    try {
      this.#grid.applyChanges(changes, { id });
    } catch (error) {
      this.#options.onError(error);
      this.#view?.live.resync();
    }
  }

  /** 다시 보이거나 네트워크가 돌아왔으면 예약한 때를 기다리지 않는다. */
  #onWake = () => {
    if (this.state === "waiting" && !document.hidden) this.reconnect();
  };

  reconnect() {
    if (this.state === "stopped") return;
    if (this.state === "online") this.#grid.setConnection("reconnecting");
    this.#drop();
    this.#start();
  }

  stop() {
    if (this.state === "stopped") return;
    this.#drop();
    const cut = this.state !== "online";
    this.state = "stopped";
    document.removeEventListener("visibilitychange", this.#onWake);
    globalThis.removeEventListener("online", this.#onWake);
    if (this.#grid[STREAM] === this) delete this.#grid[STREAM];
    this.#grid.setLocks([]);
    this.#grid.setPresence(null);
    // 스스로 그만둔 연결 때문에 저장과 조회까지 막힌 채로 두지 않는다.
    if (cut) this.#grid.setConnection("online");
  }
}

/** 그만두는 함수에 상태와 다시 잇기를 붙여 돌려준다. */
function follow(grid, open, { resume = false, ...options }, send = () => false) {
  check(typeof grid?.applyChanges === "function", "grid");
  const stream = new Stream(grid, open, { ...readOptions(options), resumes: Boolean(resume) });
  const get = (name) => ({ get: () => stream[name], enumerable: true });
  return Object.defineProperties(() => stream.stop(), {
    state: get("state"), position: get("position"), attempts: get("attempts"),
    reconnect: { value: () => stream.reconnect() }, send: { value: (data) => stream.state === "online" && send(typeof data === "string" ? data : JSON.stringify(data)) },
  });
}

/** 이어 받을 자리를 붙인 주소 */
function placeIn(url, resume, position, socket) {
  if (!resume || position === null) return url;
  if (typeof resume === "function") return resume(url, position);
  const next = new URL(url, document.baseURI);
  next.searchParams.set("from", String(position));
  if (socket) next.protocol = next.protocol.replace(/^http/, "ws");
  return next.href;
}

/** WebSocket으로 받은 변경을 표에 반영한다. */
export function followSocket(grid, url, { protocols, ...options } = {}) {
  let socket = null;
  return follow(grid, ({ position, ready, message, lost }) => {
    const mine = new WebSocket(placeIn(url, options.resume, position, true), protocols);
    socket = mine;
    mine.onopen = ready;
    mine.onmessage = ({ data }) => message(data);
    mine.onclose = lost;
    return () => {
      mine.onclose = null;
      mine.close();
    };
  }, options, (text) => {
    if (socket?.readyState !== 1) return false;
    socket.send(text);
    return true;
  });
}

/** SSE로 받은 변경을 표에 반영한다. `event`는 서버가 붙인 이름이다. */
export function followEvents(grid, url, { event = "message", withCredentials = false, ...options } = {}) {
  return follow(grid, ({ position, ready, message, lost }) => {
    const source = new EventSource(placeIn(url, options.resume, position, false), { withCredentials });
    source.onopen = ready;
    source.addEventListener(event, ({ data }) => message(data));
    source.onerror = lost;
    return () => source.close();
  }, options);
}

/** 앱이 만든 연결로 받은 변경을 표에 반영한다. */
export function followStream(grid, open, options = {}) {
  check(typeof open === "function", "open");
  return follow(grid, open, { ...options, resume: options.resume ?? true });
}
