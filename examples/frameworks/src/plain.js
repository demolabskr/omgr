import "omgr/omgr.css";
import { createGrid, renderWith } from "omgr";
import { base, columns, makeRows } from "./shared.js";

const app = document.querySelector("#app");
const picked = document.createElement("p");
picked.id = "picked";
app.append(picked);

const badge = renderWith((element, { value }) => { element.textContent = `@${value}`; });
const grid = await createGrid(app, { ...base, rows: makeRows(), columns: columns.map((column) => (column.key === "owner" ? { ...column, cell: badge } : column)) });
grid.on("select", ({ count }) => { picked.textContent = `${count}개 선택`; });
