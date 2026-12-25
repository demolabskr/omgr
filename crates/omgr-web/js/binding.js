// React와 Vue 연결의 공통 부분. 다시 그릴 때마다 새로 만들어지는 옵션에서 정말 바뀐 것만 골라 표에 넘긴다.

import { Events } from "./events.js";
import { createGrid, OmgrGridElement } from "./index.js";

const isPlain = (value) => typeof value === "object" && value !== null && [Object.prototype, null].includes(Object.getPrototypeOf(value));

const ids = new WeakMap();
let count = 0;
/** 내용을 견줄 수 없는 값은 같은 것인지로 견준다. */
const idOf = (value) => ids.get(value) ?? ids.set(value, (count += 1)).get(value);

/** 프레임워크의 컴포넌트로 그리는 셀. `watch`가 바뀐 것을 듣는다. */
export class CellStore {
  #entries = new Map();
  #listeners = new Set();
  #list = [];
  #last = 0;
  #queued = false;

  subscribe = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** 바뀌었을 때만 새 배열이다. */
  read = () => this.#list;

  /** 스크롤로 여러 셀이 함께 생기고 사라져도 한 번만 그린다. */
  changed() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      this.#list = [...this.#entries.values()];
      for (const listener of [...this.#listeners]) listener();
    });
  }

  /** `current()`는 지금 쓸 `{ component, options }`를 돌려준다. */
  cell(current) {
    const put = (id, element, { value, row, column }) => {
      this.#entries.set(id, { id, element, current, info: { value, row, column } });
      this.changed();
    };
    return {
      kind: "custom",
      mount: (element, info) => {
        // 표가 셀을 비워도 프레임워크가 자기 요소를 찾을 수 있게 한 겹을 따로 둔다.
        const holder = document.createElement("div");
        holder.className = "omgr-component";
        element.append(holder);
        const id = (this.#last += 1);
        put(id, holder, info);
        return { id, holder };
      },
      update: ({ id, holder }, info) => put(id, holder, info),
      unmount: ({ id }) => {
        this.#entries.delete(id);
        this.changed();
      },
    };
  }
}

/** 옵션에서 함수를 떼어 내, 모양이 같으면 같은 옵션으로 본다. */
class Reader {
  #latest = new Map();
  #cells = new Map();
  #store;

  constructor(store) {
    this.#store = store;
  }

  /** `{ value, sign }`. `value`의 함수는 언제나 마지막에 받은 함수를 부른다. */
  read(value, path, owner) {
    if (typeof value === "function") return { value: this.#proxy(value, path, owner), sign: "ƒ" };
    if (Array.isArray(value)) {
      const items = value.map((item, index) => this.read(item, `${path}[${isPlain(item) && typeof item.key === "string" ? item.key : index}]`, value));
      return { value: items.map((item) => item.value), sign: `[${items.map((item) => item.sign).join()}]` };
    }
    if (isPlain(value)) {
      if (path.endsWith(".cell") && value.component) return this.#component(value, path);
      const entries = Object.entries(value).filter(([, item]) => item !== undefined).map(([name, item]) => [name, this.read(item, `${path}.${name}`, value)]);
      return { value: Object.fromEntries(entries.map(([name, item]) => [name, item.value])), sign: `{${entries.map(([name, item]) => `${JSON.stringify(name)}:${item.sign}`).join()}}` };
    }
    if (typeof value === "object" && value !== null) return { value, sign: value instanceof Date ? `Date(${value.getTime()})` : `#${idOf(value)}` };
    return { value, sign: typeof value === "bigint" ? `${value}n` : JSON.stringify(value) ?? "undefined" };
  }

  /** `owner`는 함수가 들어 있던 객체다. 저장소처럼 `this`를 쓰는 함수도 원래대로 부른다. */
  #proxy(run, path, owner) {
    const found = this.#latest.get(path);
    if (found) {
      Object.assign(found, { run, owner });
      return found.call;
    }
    const entry = { run, owner, call: (...args) => entry.run.apply(entry.owner, args) };
    this.#latest.set(path, entry);
    return entry.call;
  }

  #component({ component, ...options }, path) {
    let entry = this.#cells.get(path);
    if (!entry) {
      entry = { current: null };
      entry.cell = this.#store.cell(() => entry.current);
      this.#cells.set(path, entry);
    }
    const before = entry.current;
    if (before && (before.component !== component || !sameShallow(before.options, options))) this.#store.changed();
    if (!before || before.component !== component || !sameShallow(before.options, options)) entry.current = { component, options };
    return { value: entry.cell, sign: "component" };
  }
}

function sameShallow(one, other) {
  const names = Object.keys(one);
  return names.length === Object.keys(other).length && names.every((name) => Object.is(one[name], other[name]));
}

const eventOf = (name) => {
  const found = /^on([A-Z].*)$/.exec(name)?.[1];
  const event = found && found[0].toLowerCase() + found.slice(1);
  return event && Events.has(event) ? event : null;
};

/** 속성을 옵션, 자료와 이벤트로 나눈다. 다시 그리는 동안 불러도 된다. */
export class Properties {
  #reader;

  constructor(store) {
    this.#reader = new Reader(store);
  }

  read(props) {
    const read = { options: {}, signs: {}, rows: undefined, plugins: undefined, initialState: undefined, events: {} };
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined) continue;
      const event = eventOf(name);
      if (event) read.events[event] = value;
      else if (["rows", "plugins", "initialState"].includes(name)) read[name] = value;
      else {
        const item = this.#reader.read(value, name);
        read.options[name] = item.value;
        read.signs[name] = item.sign;
      }
    }
    return read;
  }
}

/** 표 하나를 만들고, 바뀐 속성을 넘기고, 없앤다. */
export class Binding {
  #grid = null;
  #closed = false;
  #next;
  #sent = null;
  #offs = new Map();
  #work;
  #told;

  /** `told`는 `{ ready(grid), failed(error) }`다. */
  constructor(container, read, told) {
    this.#next = read;
    this.#told = told;
    this.#work = this.#open(container);
  }

  async #open(container) {
    const { options, rows, plugins, initialState } = this.#next;
    const sent = this.#next;
    try {
      // 만드는 사이 없어질 수 있으므로 문서 밖에서 만든 뒤 붙인다.
      const grid = await createGrid(document.createElement("div"), {
        ...options, ...(rows ? { rows } : {}), ...(plugins ? { plugins } : {}), ...(initialState ? { initialState } : {}),
      });
      if (this.#closed) {
        grid.destroy();
        return;
      }
      this.#grid = grid;
      this.#sent = sent;
      this.#listen();
      container.append(grid);
      // 앱의 처리기가 던져도 만드는 사이에 바뀐 속성은 넘긴다.
      try {
        this.#told.ready(grid);
      } catch (error) {
        this.#told.failed(error);
      }
    } catch (error) {
      if (!this.#closed) this.#told.failed(error);
      return;
    }
    await this.#push();
  }

  /** 구독은 처리기가 있을 때만 한다. 실행 전 확인은 처리기가 없으면 기다리지 않기 때문이다. */
  #listen() {
    const { events } = this.#next;
    for (const [name, off] of [...this.#offs]) {
      if (events[name]) continue;
      off();
      this.#offs.delete(name);
    }
    for (const name of Object.keys(events)) {
      if (!this.#offs.has(name)) this.#offs.set(name, this.#grid.on(name, (event) => this.#next.events[name]?.(event)));
    }
  }

  update(read) {
    this.#next = read;
    if (!this.#grid || this.#closed) return;
    this.#listen();
    // 앱의 처리기가 던져도 다음 속성은 넘긴다.
    this.#work = this.#work.catch(() => {}).then(() => this.#push());
  }

  async #push() {
    if (this.#closed || !this.#grid) return;
    const [before, next] = [this.#sent, this.#next];
    if (before === next) return;
    this.#sent = next;
    const names = new Set([...Object.keys(before.signs), ...Object.keys(next.signs)]);
    const changed = [...names].filter((name) => before.signs[name] !== next.signs[name]);
    const fresh = before.rows !== next.rows;
    try {
      if (changed.length > 0) await this.#grid.setOptions({ ...Object.fromEntries(changed.map((name) => [name, next.options[name]])), ...(fresh && next.rows ? { rows: next.rows } : {}) });
      else if (fresh && next.rows) this.#grid.setRows(next.rows);
    } catch (error) {
      // 틀린 옵션은 앞선 표를 둔 채 알린다. 고친 옵션을 받으면 다시 견주도록 앞선 것으로 돌린다.
      this.#sent = before;
      if (!this.#closed) this.#told.failed(error);
    }
  }

  close() {
    this.#closed = true;
    this.#grid?.destroy();
    this.#grid = null;
  }
}

/** 표의 공개 메서드 이름 */
export const METHODS = Object.getOwnPropertyNames(OmgrGridElement.prototype).filter((name) => !["constructor", "connectedCallback", "disconnectedCallback", "destroy"].includes(name));
