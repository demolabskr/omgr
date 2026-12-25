// 모듈끼리의 의존과 처리기의 오류를 알리는 규칙
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Events } from "../events.js";

test("모듈은 서로를 돌아 가져오지 않는다", () => {
  const folder = new URL("../", import.meta.url);
  const needs = new Map(readdirSync(folder).filter((name) => name.endsWith(".js")).map((name) =>
    [name, [...readFileSync(new URL(name, folder), "utf8").matchAll(/^(?:import|export)\b[^;]*?"\.\/([\w-]+\.js)";/gm)].map(([, other]) => other)]));
  assert.ok([...needs.values()].flat().length > 300);
  const done = new Set();
  const walk = (name, path) => {
    const at = path.indexOf(name);
    assert.equal(at, -1, [...path.slice(at), name].join(" → "));
    if (done.has(name)) return;
    for (const other of needs.get(name) ?? []) walk(other, [...path, name]);
    done.add(name);
  };
  for (const name of needs.keys()) walk(name, []);
});

const later = () => new Promise((resolve) => { setTimeout(resolve); });

test("처리기가 바로 던지든 늦게 실패하든 한 번씩 알리고 다음 처리기를 부른다", async () => {
  const failed = [];
  const events = new Events((error) => failed.push(error.message));
  const called = [];
  events.on("query", () => { throw new Error("바로"); });
  events.on("query", async () => { throw new Error("늦게"); });
  events.on("query", () => called.push("다음"));
  events.emit("query", {});
  await later();
  assert.deepEqual([failed, called], [["바로", "늦게"], ["다음"]]);
  // 오류를 알리는 처리기의 오류는 다시 알리지 않는다.
  events.on("error", async () => { throw new Error("오류 처리기"); });
  events.emit("error", {});
  await later();
  assert.equal(failed.length, 2);
});

test("바로 답해야 하는 확인에서 약속을 돌려주면 거절하고 늦은 실패도 알린다", async () => {
  const failed = [];
  const events = new Events((error) => failed.push(error.message));
  events.on("beforeCopy", async () => { throw new Error("늦게"); });
  const ran = [];
  events.guard("beforeCopy", {}, () => ran.push("실행"), { stop: () => ran.push("멈춤"), sync: true });
  await later();
  assert.deepEqual([ran, failed], [["멈춤"], ["늦게"]]);
});
