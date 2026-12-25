import "omgr/omgr.css";
import { createGrid } from "omgr";
import js from "./js.js";
import rust from "./rust.js";
import ts from "./ts.ts";

// 모든 자료는 가상이다.
const rows = Array.from({ length: 5000 }, (_, at) => ({ id: `box-${at + 1}`, name: `가상 상자 ${at + 1}`, code: `B${1000 + ((at * 37) % 9000)}` }));

const grid = await createGrid(document.querySelector("#app"), {
  label: "상자 목록", rowKey: "id", rows, pageSize: 10, pageSizes: [10, 100, 500], plugins: [js, ts, rust],
  filters: [{ key: "name", label: "이름", options: [{ value: "가상 상자 1", label: "첫 상자" }] }],
  columns: [{ key: "name", title: "이름", filterable: true, flex: 1 }, { key: "code", title: "품번", width: 160 }],
});
window.grid = grid;
document.documentElement.dataset.ready = "";
