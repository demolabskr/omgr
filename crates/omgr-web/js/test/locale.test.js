import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { OmgrError } from "../core.js";
import { createTranslator, hasLocale, MESSAGES, messagesOf, registerLocale } from "../messages.js";
import { localize, readLocale, readOptions } from "../options.js";

const rejects = (run, path) => assert.throws(run, (error) => error instanceof OmgrError && error.code === "OPTION_INVALID" && error.path === path);

test("문구는 messages 옵션, 언어팩, 부모, 한국어 순으로 찾는다", () => {
  registerLocale("ja", { extends: "en", messages: { reset: "リセット", search: "検索" }, name: "日本語" });
  registerLocale("ja-JP", { extends: "ja", messages: { search: "さがす" } });
  registerLocale("fr", { messages: { reset: "Réinitialiser" } });
  const options = readOptions({ columns: [{ key: "a", title: "가" }], rows: [], locale: "ja-JP", messages: { retry: "もう一度" } });
  const { messages } = localize(options);
  assert.deepEqual([messages.retry, messages.search, messages.reset, messages.pageNext], ["もう一度", "さがす", "リセット", "Next"]);
  assert.equal(messagesOf("fr").search, MESSAGES.ko.search);
  assert.equal(createTranslator(messages, "ja-JP")("total", { total: 1000 }), "1,000 total");
});

test("Label은 등록한 언어를 받고 부모, 한국어 순으로 찾는다", () => {
  registerLocale("de", { extends: "en" });
  const options = readOptions({
    columns: [{ key: "a", title: { ko: "코드", en: "Code", de: "Kennung" } }, { key: "b", title: { en: "Name", ko: "이름" } }],
    rows: [], locale: "de",
  });
  assert.deepEqual(localize(options).columns.map((column) => column.title), ["Kennung", "Name"]);
  assert.deepEqual(localize(options, "ko").columns.map((column) => column.title), ["코드", "이름"]);
  rejects(() => readOptions({ columns: [{ key: "a", title: { xx: "?" } }], rows: [] }), "columns[0].title");
});

test("잘못된 등록은 거절하고 앞선 언어팩을 유지한다", () => {
  registerLocale("es", { messages: { reset: "Restablecer" } });
  registerLocale("es-MX", { extends: "es" });
  rejects(() => registerLocale("es", { extends: "es-MX" }), "locale.extends");
  rejects(() => registerLocale("es", { extends: "es" }), "locale.extends");
  rejects(() => registerLocale("es", { extends: "zz" }), "locale.extends");
  registerLocale("pt", { messages: { nothing: "x", reset: "Redefinir" } });
  assert.deepEqual([messagesOf("pt").nothing, messagesOf("pt").reset], [undefined, "Redefinir"]);
  rejects(() => registerLocale("es", { messages: { reset: 1 } }), "locale.messages.reset");
  rejects(() => registerLocale("es", { title: "x" }), "locale.title");
  for (const name of ["ko", "en", "", "not a tag"]) rejects(() => registerLocale(name, {}), "locale.name");
  assert.equal(messagesOf("es-MX").reset, "Restablecer");
  rejects(() => readLocale("zz"), "locale");
  assert.equal(hasLocale("constructor"), false);
});

test("등록하지 않은 지역은 지역을 뺀 언어의 문구를 쓴다", () => {
  registerLocale("th", { extends: "en", messages: { reset: "รีเซ็ต" } });
  registerLocale("zh-Hant", { messages: { reset: "重設" } });
  assert.deepEqual(["ko-KR", "en-US", "th-TH", "zh-Hant-TW", "zh-TW", "xx-KR", "ko-", "ko_KR", "", null].map(hasLocale), [true, true, true, true, false, false, false, false, false, false]);
  assert.deepEqual(["ko-KR", "en-US", "th-TH", "zh-Hant-TW"].map((name) => messagesOf(name).reset), [MESSAGES.ko.reset, MESSAGES.en.reset, "รีเซ็ต", "重設"]);
  assert.equal(messagesOf("th-TH").search, MESSAGES.en.search);
  // 숫자와 날짜는 받은 태그 그대로 표시한다.
  const options = readOptions({ columns: [{ key: "a", title: { ko: "코드", en: "Code", "en-GB": "Ref" } }], rows: [], locale: "en-GB" });
  assert.equal(localize(options).locale, "en-GB");
  assert.deepEqual(["en-GB", "en-US", "ko-KR"].map((name) => localize(options, name).columns[0].title), ["Ref", "Code", "코드"]);
  // 따로 등록하면 그 언어팩을 먼저 쓴다. 부모는 등록한 이름만 받는다.
  registerLocale("ko-KR", { messages: { reset: "처음으로" } });
  assert.deepEqual([messagesOf("ko-KR").reset, messagesOf("ko").reset], ["처음으로", MESSAGES.ko.reset]);
  rejects(() => registerLocale("en-AU", { extends: "en-NZ" }), "locale.extends");
});

test("상태의 제목만 바꾸면 내장 설명을 붙이지 않는다", () => {
  const texts = (messages) => {
    const found = localize(readOptions({ columns: [{ key: "a", title: "가" }], rows: [], messages })).messages;
    return ["noMatch", "offline"].map((name) => createTranslator(found, "ko").optional(`status.${name}.text`));
  };
  const { "status.noMatch.text": noMatch, "status.offline.text": offline } = MESSAGES.ko;
  assert.deepEqual(texts({}), [noMatch, offline]);
  assert.deepEqual(texts({ "status.noMatch": "없습니다." }), ["", offline]);
  assert.deepEqual(texts({ "status.noMatch": "없습니다.", "status.noMatch.text": "다시 찾아 보세요." }), ["다시 찾아 보세요.", offline]);
});

test("길잡이에 적은 테마 변수와 문구 키가 실제로 있다", () => {
  const guide = readFileSync(new URL("../../../../docs/appearance.md", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../omgr.css", import.meta.url), "utf8");
  const [, part] = /### 테마 변수와 문구 키\n([\s\S]*?)\n## /.exec(guide);
  const names = [...part.matchAll(/`(--omgr-[\w-]+)`/g)].map(([, name]) => name);
  assert.ok(names.length >= 6);
  for (const name of names) assert.ok(styles.includes(`${name}:`), name);
  const keys = [...part.matchAll(/^\| `([\w.]+)` \| (.+) \|$/gm)];
  assert.ok(keys.length >= 4);
  for (const [, key, text] of keys) assert.equal(MESSAGES.ko[key], text, key);
});
