import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columns, filters } from "./orders.js";

const api = createApi("kim");

for (const section of document.querySelectorAll("[data-label]")) {
  const { label } = section.dataset;
  const area = section.querySelector(".grid-area");
  const connect = section.querySelector("[data-action=connect]");
  const disconnect = section.querySelector("[data-action=disconnect]");
  const grid = await createGrid(area, { label, columns, filters, pageSizes: [10, 30, 50], ...api.grid });

  disconnect.addEventListener("click", () => {
    grid.destroy();
    disconnect.disabled = true;
    connect.disabled = false;
    connect.focus();
  });
  // 같은 요소를 다시 붙이면 처음 옵션으로 새로 시작한다.
  connect.addEventListener("click", () => {
    area.append(grid);
    connect.disabled = true;
    disconnect.disabled = false;
    disconnect.focus();
  });
  disconnect.disabled = false;
}
