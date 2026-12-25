// 앱의 함수로 정한 필터(`filters[].test`나 `testAll`)와 정렬(`columns[].compare`)을 숫자 열로 바꿔 핵심 로직에 넣는다.
// 쪽, 합계, 계층, 선택과 내보내기가 모두 같은 결과를 쓰게 하기 위해서다.

import { OmgrError } from "./core.js";

const orderName = (key) => `\u0000order:${key}`;
const testName = (key) => `\u0000test:${key}`;
const isBlank = (value) => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** 비교 함수로 정한 순위. 같은 값은 같은 순위이고 빈 값은 NaN이라 언제나 뒤에 놓인다. */
export function ranksOf(rows, key, compare) {
  const ranks = new Float64Array(rows.length).fill(Number.NaN);
  const places = [];
  rows.forEach((row, at) => { if (!isBlank(row[key])) places.push(at); });
  const order = (one, other) => Number(compare(rows[one][key], rows[other][key], rows[one], rows[other])) || 0;
  places.sort((one, other) => order(one, other) || one - other);
  let rank = 0;
  places.forEach((at, index) => {
    if (index > 0 && order(places[index - 1], at) !== 0) rank += 1;
    ranks[at] = rank;
  });
  return ranks;
}

export class Derived {
  #orders;
  #tests;
  #failed;
  /** 열마다 지금 채워 둔 값의 이름. 자료가 바뀌면 비운다. */
  #filled = new Map();
  /** 던진 비교 함수의 열. 자료가 바뀔 때까지 기본 순서로 정렬한다. */
  #broken = new Set();

  constructor({ columns, filters }, failed) {
    this.#orders = new Map(columns.filter(({ compare }) => compare).map(({ key, compare }) => [key, compare]));
    this.#tests = new Map(filters.filter(({ test, testAll }) => test || testAll).map(({ key, test, testAll }) => [key, { test, testAll }]));
    this.#failed = failed;
  }

  get isEmpty() {
    return this.#orders.size === 0 && this.#tests.size === 0;
  }

  /** 핵심 로직의 표에 더할 열 */
  get fields() {
    const field = (key, given) => ({ key, type: "number", searchable: false, filterable: false, sortable: false, parents: {}, ...given });
    return [
      ...[...this.#orders.keys()].map((key) => field(orderName(key), { sortable: true })),
      ...[...this.#tests.keys()].map((key) => field(testName(key), { filterable: true })),
    ];
  }

  /** 자료가 바뀌었다. 다음 조회에서 다시 계산한다. */
  forget() {
    this.#filled.clear();
    this.#broken.clear();
  }

  /** 요청을 핵심 로직의 열로 바꾸고 필요한 열을 채운다. */
  read(request, table, rows) {
    if (this.isEmpty) return request;
    const filters = {};
    for (const [key, value] of Object.entries(request.filters ?? {})) {
      const test = this.#tests.get(key);
      if (!test) {
        filters[key] = value;
        continue;
      }
      this.#fill(table, testName(key), value, () => this.#passing(rows, test, value));
      filters[testName(key)] = "1";
    }
    const sorted = (list) => list.map((item) => {
      const compare = this.#orders.get(item.key);
      if (!compare || !this.#ranked(table, rows, item.key, compare)) return item;
      return { ...item, key: orderName(item.key) };
    });
    const next = { ...request, filters, sort: sorted(request.sort ?? []) };
    if (Array.isArray(request.tree?.sort)) next.tree = { ...request.tree, sort: sorted(request.tree.sort) };
    return next;
  }

  #passing(rows, { test, testAll }, value) {
    if (testAll) {
      try {
        const passed = testAll(rows, value);
        if (!(Array.isArray(passed) || ArrayBuffer.isView(passed)) || passed.length !== rows.length) throw new OmgrError("RESPONSE_INVALID");
        return Float64Array.from(passed, (one) => (one ? 1 : Number.NaN));
      } catch (error) {
        this.#failed(error);
        return new Float64Array(rows.length).fill(Number.NaN);
      }
    }
    let failure = null;
    const passed = Float64Array.from(rows, (row) => {
      try {
        return test(row, value) ? 1 : Number.NaN;
      } catch (error) {
        failure ??= error;
        return Number.NaN;
      }
    });
    if (failure) this.#failed(failure);
    return passed;
  }

  #ranked(table, rows, key, compare) {
    if (this.#broken.has(key)) return false;
    try {
      this.#fill(table, orderName(key), "", () => ranksOf(rows, key, compare));
      return true;
    } catch (error) {
      this.#broken.add(key);
      this.#failed(error);
      return false;
    }
  }

  #fill(table, name, mark, make) {
    if (this.#filled.get(name) === mark) return;
    const values = make();
    table.fill(name, values);
    this.#filled.set(name, mark);
  }
}
