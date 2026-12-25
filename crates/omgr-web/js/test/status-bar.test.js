import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTranslator, MESSAGES } from "../messages.js";
import { STATUS_ITEMS } from "../status-bar.js";
import { readStatusItems } from "../options-editing.js";

const view = (more = {}) => ({
  t: createTranslator(MESSAGES.ko, "ko"), options: { locale: "ko", region: null }, canReset: false, connection: "online", loadedAt: null, edits: null,
  snapshot: { status: "ready", matched: null, selectedCount: 0 }, totals: { cellText: () => "" }, cells: { snapshot: { current: null, count: 0 } },
  columns: { visible: ["name"] }, columnsByKey: new Map([["name", { title: "이름" }]]), ...more,
});
const texts = (given) => Object.fromEntries(Object.entries(STATUS_ITEMS).map(([name, { text }]) => [name, text(given)]));

test("보일 것이 없으면 모든 항목이 빈 글자다", () => {
  assert.deepEqual([...new Set(Object.values(texts(view())))], [""]);
});

test("받아들이는 이름마다 보일 글자가 있고 타입과 같다", () => {
  const shown = texts(view({
    canReset: true, connection: "offline", loadedAt: new Date(0), edits: { counts: { rows: 2 } },
    snapshot: { status: "loading", matched: 30, selectedCount: 3 }, totals: { cellText: () => "합계 3" }, cells: { snapshot: { current: { row: 4, column: 0 }, count: 6 } },
  }));
  for (const [name, text] of Object.entries(shown)) assert.match(text, /[가-힣]/, name);
  assert.match(shown.place, /5.*이름/);
  assert.deepEqual(readStatusItems(Object.keys(STATUS_ITEMS)), Object.keys(STATUS_ITEMS));
  const [, union] = /export type StatusItem =([^;]+);/.exec(readFileSync(new URL("../index.d.ts", import.meta.url), "utf8"));
  assert.deepEqual([...union.matchAll(/"(\w+)"/g)].map(([, name]) => name).sort(), Object.keys(STATUS_ITEMS).sort());
});
