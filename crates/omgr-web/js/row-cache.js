// 서버에서 받은 행을 보관한다. 보관한 것은 서버가 지금도 볼 수 있다고 답한 뒤에만 쓴다.

import { indexedStore } from "./indexed-store.js";

const ROOT = "omgr-rows:1:";
/** 메뉴 하나에 보관하는 응답의 수 */
const LIMIT = 20;
/** 느린 저장소를 이만큼만 기다린다(ms). */
const PATIENCE = 300;

function browserStore(area) {
  return {
    read: (name) => area.getItem(name),
    write: (name, text) => area.setItem(name, text),
    remove(prefix) {
      for (let at = area.length - 1; at >= 0; at -= 1) {
        const name = area.key(at);
        if (name.startsWith(prefix)) area.removeItem(name);
      }
    },
  };
}

/** `store`는 "session", "local", "indexed"나 `{ read, write, remove }`다. 저장소를 쓸 수 없는 환경이면 null이다. */
function openStore(store) {
  if (typeof store === "object") return store;
  if (store === "indexed") return indexedStore();
  try {
    return browserStore(store === "session" ? sessionStorage : localStorage);
  } catch {
    return null;
  }
}

export class RowCache {
  #store;
  #menu;
  #prefix;
  #user;
  #life;
  #ready = null;
  /** 지우기 전에 시작한 쓰기가 나중에 끝나 되살아나지 않게 한다. */
  #turn = 0;
  /** 쓰기와 지우기는 차례대로 한다. */
  #tail = Promise.resolve();

  constructor({ store, seconds }, { user, menu }) {
    this.#store = openStore(store);
    this.#menu = `${ROOT}${encodeURIComponent(menu)}:`;
    this.#user = user;
    this.#prefix = `${this.#menu}${encodeURIComponent(user)}:`;
    this.#life = seconds * 1000;
  }

  /** 저장소가 던지거나 늦으면 없는 것으로 본다. */
  async #try(run) {
    if (!this.#store) return null;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), PATIENCE); });
    try {
      return await Promise.race([Promise.resolve(run()).catch(() => null), late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 같은 메뉴를 다른 사용자가 썼으면 모두 지운다. */
  #open() {
    this.#ready ??= (async () => {
      const owner = `${this.#menu}owner`;
      if (await this.#try(() => this.#store.read(owner)) === this.#user) return;
      await this.#try(() => this.#store.remove(this.#menu));
      await this.#try(() => this.#store.write(owner, this.#user));
    })();
    return this.#ready;
  }

  /** 기다리기를 그만둔 쓰기도 끝까지 지켜보고, 그사이 지웠으면 다시 지운다. */
  #put(name, text, turn) {
    return this.#try(async () => {
      await this.#store.write(name, text);
      if (turn !== this.#turn) await this.#store.remove(name);
    });
  }

  /** 글자로 바꿀 수 없는 값(BigInt, 서로 가리키는 객체)이 있으면 null이다. */
  #text(value) {
    try {
      return JSON.stringify(value);
    } catch {
      return null;
    }
  }

  #parse(text) {
    try {
      const value = JSON.parse(text);
      return typeof value === "object" && value !== null ? value : null;
    } catch {
      return null;
    }
  }

  /** 조건은 이름에 그대로 쓰지 않는다. 저장소의 이름에 검색어가 드러난다. */
  async #name(query) {
    const bytes = new TextEncoder().encode(query);
    // 보안 연결이 아니면 요약 함수가 없다. 그때는 저장하지 않는다.
    const digest = await globalThis.crypto?.subtle?.digest("SHA-256", bytes);
    return digest ? this.#prefix + Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("") : null;
  }

  /** 보관한 응답. 시간이 지났거나 다른 조건이면 null이다. */
  async read(query) {
    if (!this.#store) return null;
    const turn = this.#turn;
    await this.#open();
    const name = await this.#name(query);
    if (!name) return null;
    const kept = this.#parse(await this.#try(() => this.#store.read(name)));
    if (!kept || turn !== this.#turn) return null;
    if (Number.isFinite(kept.at) && Math.abs(Date.now() - kept.at) < this.#life && typeof kept.response === "object") return kept.response;
    await this.#try(() => this.#store.remove(name));
    return null;
  }

  write(query, response) {
    if (!this.#store) return this.#tail;
    const turn = this.#turn;
    this.#tail = this.#tail.then(async () => {
      await this.#open();
      const name = await this.#name(query);
      if (!name || turn !== this.#turn) return;
      const index = `${this.#prefix}index`;
      const listed = this.#parse(await this.#try(() => this.#store.read(index)));
      const names = [name, ...(Array.isArray(listed) ? listed : []).filter((item) => typeof item === "string" && item.startsWith(this.#prefix) && item !== name)];
      for (const old of names.splice(LIMIT)) await this.#try(() => this.#store.remove(old));
      if (turn !== this.#turn) return;
      // 가득 찼으면 보관하지 않고 이어 간다.
      const text = this.#text({ at: Date.now(), response });
      if (text === null) return;
      await this.#put(name, text, turn);
      if (turn === this.#turn) await this.#put(index, JSON.stringify(names), turn);
      if (turn !== this.#turn) await this.#try(() => this.#store.remove(this.#prefix));
    });
    return this.#tail;
  }

  /** 이 사용자의 이 메뉴에서 보관한 것을 모두 지운다. 브라우저의 저장소는 바로 지워진다. */
  clear() {
    this.#turn += 1;
    if (!this.#store) return this.#tail;
    if (typeof this.#store.remove === "function") {
      try {
        // 앞선 쓰기를 기다리지 않고 지금 있는 것부터 지운다.
        Promise.resolve(this.#store.remove(this.#prefix)).catch(() => {});
      } catch {
        // 아래에서 한 번 더 지운다.
      }
    }
    this.#tail = this.#tail.then(() => this.#try(() => this.#store.remove(this.#prefix)));
    return this.#tail;
  }
}
