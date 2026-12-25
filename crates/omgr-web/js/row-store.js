// 받은 행. 쪽을 넘기는 방식에서는 한 쪽이 전부이고, 한 목록으로 보는 방식에서는 구간마다 나눠 갖는다.

/** 이어 불러올 때 아래에 미리 자리를 두는 행 수. 여기가 보이면 다음 구간을 요청한다. */
const AHEAD = 3;
/** 화면에서 가까운 순서로 기억하는 구간 수 */
const KEPT = 20;

export class RowStore {
  #blocks = new Map();
  #reach = 0;
  /** 받은 내용이 바뀔 때마다 는다. */
  version = 0;
  /** 새 조회 결과를 받을 때마다 는다. */
  result = 0;
  size = 1;
  total = 0;
  /** 첫 행 앞에 있는 다른 쪽의 행 수 */
  offset = 0;
  infinite = false;

  /** 커서로 이어 받아 자리를 둘 행 수가 달라졌다. `after`를 주면 그 뒤의 구간은 이어지지 않으므로 버린다. */
  extend(total, after = null) {
    this.total = total;
    if (after === null) return;
    for (const block of this.#blocks.keys()) if (block > after) this.#blocks.delete(block);
    this.#reach = Math.min(this.#reach, after);
    this.version += 1;
  }

  /** 새 조회 결과로 바꾼다. 쪽을 넘기는 방식은 `size`를 주지 않는다. */
  reset(rows, { block = 1, size = Math.max(rows.length, 1), total = rows.length, offset = 0, infinite = false } = {}) {
    this.#blocks.clear();
    this.#reach = 0;
    Object.assign(this, { size, total, offset, infinite });
    this.result += 1;
    this.put(block, rows);
  }

  clear() {
    this.reset([]);
  }

  put(block, rows) {
    this.#blocks.set(block, { rows, looks: null });
    this.#reach = Math.max(this.#reach, block);
    this.version += 1;
  }

  /** 이어 불러온 데보다 먼 행으로 바로 간다. 사이의 구간은 볼 때 받는다. */
  reach(index) {
    if (!this.infinite) return;
    this.#reach = Math.max(this.#reach, this.blockOf(Math.min(index, this.total - 1)));
  }

  has(block) {
    return this.#blocks.has(block);
  }

  blockOf(index) {
    return Math.floor(index / this.size) + 1;
  }

  /** 받지 않았으면 undefined다. */
  get(index) {
    return this.#blocks.get(this.blockOf(index))?.rows[index % this.size];
  }

  /** 행 하나의 값을 바꾼다. 자리는 그대로다. */
  replace(index, row) {
    const part = this.#blocks.get(this.blockOf(index));
    part.rows[index % this.size] = row;
    part.looks = null;
    this.version += 1;
  }

  /** 화면에 둘 행 수 */
  get extent() {
    return this.infinite ? Math.min(this.total, this.reached + AHEAD) : this.total;
  }

  /** 이어 불러온 데까지의 행 수 */
  get reached() {
    return Math.min(this.total, this.#reach * this.size);
  }

  get empty() {
    return this.total === 0;
  }

  /** `[첫 행의 순번, 구간]`을 차례로 준다. */
  * blocks() {
    for (const [block, part] of this.#blocks) yield [(block - 1) * this.size, part, block];
  }

  indexOf(match) {
    for (const [first, { rows }] of this.blocks()) {
      const at = rows.findIndex(match);
      if (at >= 0) return first + at;
    }
    return -1;
  }

  /** 서식 판정을 다시 하게 한다. */
  forgetLooks() {
    for (const [, part] of this.blocks()) part.looks = null;
  }

  /** 화면에 필요한 구간(`needed`)에서 먼 구간을 버리고 버린 번호를 돌려준다. */
  trim(needed) {
    const distance = (block) => Math.min(...needed.map((other) => Math.abs(other - block)));
    const far = [...this.#blocks.keys()].sort((a, b) => distance(a) - distance(b)).slice(Math.max(KEPT, needed.length));
    for (const block of far) this.#blocks.delete(block);
    return far;
  }
}
