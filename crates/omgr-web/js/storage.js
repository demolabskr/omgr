// 사용자와 메뉴별로 기억하는 값. 저장할 수 없는 환경에서도 표는 그대로 동작한다.

const RECENT_LIMIT = 10;

export class Memory {
  #key;
  /** 저장하지 않는 표에서도 바꾼 단축키는 표를 떼기 전까지 쓴다. */
  #keys = {};

  /** 저장하지 못한 것을 알렸다. 이어지는 실패는 다시 알리지 않는다. */
  #told = false;
  #failed;

  /** `place`가 없으면 아무것도 저장하지 않는다. `failed`는 저장하지 못했을 때 부른다. */
  constructor(place, failed = () => {}) {
    this.#failed = failed;
    this.#key = place && `omgr:1:${encodeURIComponent(place.user)}:${encodeURIComponent(place.menu)}`;
  }

  #read() {
    if (!this.#key) return {};
    try {
      const value = JSON.parse(localStorage.getItem(this.#key) ?? "{}");
      return typeof value === "object" && value !== null ? value : {};
    } catch {
      return {};
    }
  }

  #write(change) {
    if (!this.#key) return;
    try {
      localStorage.setItem(this.#key, JSON.stringify({ ...this.#read(), ...change }));
      this.#told = false;
    } catch {
      // 저장 공간이 없거나 막혀 있다. 표는 그대로 쓴다.
      if (this.#told) return;
      this.#told = true;
      this.#failed();
    }
  }

  get pageSize() {
    return this.#read().pageSize;
  }

  set pageSize(pageSize) {
    this.#write({ pageSize });
  }

  /** 열 배치, 밀도, 테마와 조건부 서식 */
  get layout() {
    const { layout } = this.#read();
    return typeof layout === "object" ? layout : null;
  }

  set layout(layout) {
    this.#write({ layout });
  }

  /** 끌어서 바꾼 표의 높이(px). 바꾸지 않았으면 null이다. */
  get height() {
    return this.#read().height ?? null;
  }

  set height(height) {
    this.#write({ height });
  }

  /** 카드와 표 가운데 사용자가 고른 것. 기기마다 화면이 달라 보기에는 저장하지 않는다. */
  get cards() {
    return this.#read().cards ?? null;
  }

  set cards(cards) {
    this.#write({ cards });
  }

  /** 옆 패널의 열린 탭, 폭과 좌우 */
  get panel() {
    const { panel } = this.#read();
    return typeof panel === "object" ? panel : null;
  }

  set panel(panel) {
    this.#write({ panel });
  }

  /** 사용자가 바꾼 단축키. 명령에서 키로 이어진다. */
  get keys() {
    if (!this.#key) return this.#keys;
    const { keys } = this.#read();
    return typeof keys === "object" && keys !== null && !Array.isArray(keys) ? keys : {};
  }

  set keys(keys) {
    this.#keys = keys;
    this.#write({ keys });
  }

  /** 가져올 때 쓴 열 연결. 머리글의 이름에서 열의 키로 이어지고, 가져오지 않기로 했으면 null이다. 값은 담지 않는다. */
  get mapping() {
    const { mapping } = this.#read();
    if (typeof mapping !== "object" || mapping === null || Array.isArray(mapping)) return {};
    return Object.fromEntries(Object.entries(mapping).filter(([, key]) => key === null || typeof key === "string"));
  }

  set mapping(mapping) {
    this.#write({ mapping });
  }

  /** 단축키, 최근 검색어까지 모두 잊는다. */
  clear() {
    this.#keys = {};
    if (!this.#key) return;
    try {
      localStorage.removeItem(this.#key);
    } catch {
      // 저장 공간이 막혀 있다.
    }
  }

  get recent() {
    const { recent } = this.#read();
    return Array.isArray(recent) ? recent.filter((text) => typeof text === "string").slice(0, RECENT_LIMIT) : [];
  }

  remember(text) {
    const word = text.trim();
    if (word) this.#write({ recent: [word, ...this.recent.filter((item) => item !== word)].slice(0, RECENT_LIMIT) });
  }

  forgetRecent() {
    this.#write({ recent: [] });
  }
}
