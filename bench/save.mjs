// 브라우저 처리 표에서 많은 행을 한 번에 저장하는 시간을 잰다.  npm run bench:save -- --url http://127.0.0.1:4173
//   --rows 수     한 번에 저장할 행의 수. 기본은 10000이다
//   --repeat 수   되풀이할 횟수. 가운데 값을 적는다. 기본은 5다
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { median } from "./report.js";

const { values: { url, rows, repeat } } = parseArgs({ options: { url: { type: "string", default: "http://127.0.0.1:4173" }, rows: { type: "string", default: "10000" }, repeat: { type: "string", default: "5" } } });
const { chromium } = createRequire(fileURLToPath(new URL("../tests/e2e/package.json", import.meta.url)))("playwright");

/** 한 번에 더할 수 있는 새 행의 한도 */
const FRESH = 500;

/** 페이지 안에서 표를 새로 만들어 한 번 저장한다. `fresh`면 새 행을, 아니면 있는 행을 고쳐 저장한다. */
const once = async ({ count, fresh }) => {
  const { createGrid } = await import("omgr");
  document.body.replaceChildren(document.createElement("main"));
  const grid = await createGrid(document.querySelector("main"), {
    rowKey: "id", rows: Array.from({ length: fresh ? 10_000 : count }, (_, at) => ({ id: `r${at}`, name: `가상 ${at}`, count: at })),
    columns: [{ key: "id", title: "번호", editable: true }, { key: "name", title: "이름", editable: true }, { key: "count", title: "수량", type: "number", editable: true }],
    editing: { when: "manual", rows: { add: true } },
  });
  while (!["ready", "empty"].includes(grid.dataset.status)) await new Promise(requestAnimationFrame);
  if (fresh) grid.addRows(Array.from({ length: count }, (_, at) => ({ id: `n${at}`, name: `가상 ${at}`, count: at })), { near: { key: "r0", side: "below" } });
  else grid.setCells(Array.from({ length: count }, (_, at) => ({ key: `r${at}`, column: "count", value: at + 1 })));
  const started = performance.now();
  const saved = await grid.saveChanges();
  const time = performance.now() - started;
  grid.destroy();
  return { saved, time };
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(`${url}/two.html`);
  for (const [fresh, count] of [[false, Number(rows)], [true, FRESH]]) {
    const runs = [];
    for (let at = 0; at < Number(repeat); at += 1) runs.push(await page.evaluate(once, { count, fresh }));
    if (runs.some(({ saved }) => !saved)) throw new Error("저장하지 못했습니다.");
    console.log(`${fresh ? "새 행" : "고친 행"} ${count.toLocaleString("ko")}개 저장: ${Math.round(median(runs.map(({ time }) => time)))}ms`);
  }
} finally {
  await browser.close();
}
