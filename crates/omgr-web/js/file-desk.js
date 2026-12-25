// 파일 엔진에 맡길 일의 창구. Worker와 화면이 같은 코드를 쓴다. 읽은 파일은 닫을 때까지 여기에만 있다.

const toJson = (value) => JSON.stringify(value ?? null);
const fromJson = (text) => JSON.parse(text);

export class FileDesk {
  #api;
  #files = new Map();
  #next = 1;
  #check = null;
  /** 나눠 만드는 파일: 번호 → { file, parts } */
  #splits = new Map();

  /** `api`는 WebAssembly 모듈이 내보낸 것이다. */
  constructor(api) {
    this.#api = api;
  }

  run(name, args) {
    return this[name](args);
  }

  open({ name, bytes, limits }) {
    const file = new this.#api.ImportFile(name, new Uint8Array(bytes), limits ? toJson(limits) : "");
    const id = this.#next;
    this.#next += 1;
    this.#files.set(id, file);
    return { id, ...fromJson(file.inspection()) };
  }

  close({ id }) {
    this.#files.get(id)?.free();
    this.#files.delete(id);
  }

  read({ id, options }) {
    return fromJson(this.#files.get(id).read(toJson(options)));
  }

  suggest({ id, targets }) {
    return fromJson(this.#files.get(id).suggest(toJson(targets)));
  }

  /** 시트에 붙인 그림의 자리. 내용은 `picture`로 따로 받는다. */
  pictures({ id, options }) {
    return fromJson(this.#files.get(id).pictures(toJson(options ?? {})));
  }

  picture({ id, picture }) {
    return this.#files.get(id).picture(picture);
  }

  /** 모든 파일을 한 번에 바꾸고 견준다. `files`는 `[{ id, mapping }]`이고 null이면 앞선 연결과 고친 셀을 그대로 쓴다. */
  review({ files, plan, existing }) {
    if (files || !this.#check) {
      this.#check?.free();
      this.#check = new this.#api.ImportCheck();
      for (const { id, mapping } of files) this.#check.add(this.#files.get(id), toJson(mapping));
    }
    this.#check.convert(toJson(plan));
    this.#check.compare(existing ? toJson(existing) : "", plan.mode);
    return this.summary();
  }

  /** 건수, 오류 요약과 권고 */
  summary() {
    return fromJson(this.#check.summary());
  }

  /** 서버가 견준 결과를 받는다. */
  mark({ marks }) {
    this.#check.mark(toJson(marks));
    return this.summary();
  }

  /** 순번으로 고른 행 */
  some({ indexes }) {
    return fromJson(this.#check.some(toJson(indexes)));
  }

  /** 이미 반영한 행을 뺀다. */
  drop({ indexes }) {
    this.#check.drop(toJson(indexes));
  }

  rows({ from, count, filter }) {
    return fromJson(this.#check.rows(from, count, filter));
  }

  edit({ index, key, text }) {
    return fromJson(this.#check.edit(index, key, text));
  }

  exclude({ index, on }) {
    return fromJson(this.#check.exclude(index, on));
  }

  /** 앱의 검사 함수나 서버가 알린 오류를 붙인다. */
  fail({ errors }) {
    for (const { index, key = "", code, message = "" } of errors) this.#check.fail(index, key, code, message);
    return this.summary();
  }

  output({ only }) {
    return fromJson(this.#check.output(only));
  }

  errors({ titles }) {
    return this.#check.errorsCsv(toJson(titles));
  }

  write({ book, options }) {
    return this.#api.writeFile(toJson(book), toJson(options));
  }

  /** 나눠 만들기를 시작한다. 만들 파일의 수는 크기 때문에 늘 수 있다. */
  split({ book, options, plan }) {
    const file = new this.#api.SplitFile(toJson(book), toJson(options), toJson(plan));
    const id = this.#next;
    this.#next += 1;
    this.#splits.set(id, { file, parts: 0 });
    return { id, left: file.left() };
  }

  /** 파일 하나를 만든다. 남은 것이 없으면 null이다. */
  part({ id }) {
    const split = this.#splits.get(id);
    const rows = split.file.step();
    if (rows === undefined) return null;
    split.parts += 1;
    return { rows, left: split.file.left() };
  }

  /** 만든 것을 하나로 묶고 이름을 짓는다. 파일이 하나면 그대로 준다. */
  pack({ id, template, values }) {
    const { file, parts } = this.#splits.get(id);
    this.#splits.delete(id);
    const { files, bundle } = fromJson(file.names(template, toJson(values)));
    try {
      return { bytes: file.finish(files), fileName: bundle, zipped: parts > 1 };
    } finally {
      file.free();
    }
  }

  name({ template, values }) {
    return this.#api.fileName(template, toJson(values));
  }
}
