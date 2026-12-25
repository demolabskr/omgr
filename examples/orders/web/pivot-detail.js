// 피벗의 한 자리에 든 원본을 별도 화면으로 본다. 모든 자료는 가상이다.
import { createPivotDetail } from "omgr";
import { fields } from "./pivot-fields.js";
import { sales, SMALL } from "./sales.js";

const asked = new URLSearchParams(location.search);
const rows = asked.has("small") ? SMALL : sales(Number(asked.get("rows") ?? 1200));
const back = document.querySelector("#back");
// 피벗에서 왔으면 뒤로 가서 보던 자리로 돌아간다.
back.addEventListener("click", (event) => {
  if (history.length < 2) return;
  event.preventDefault();
  history.back();
});

window.grid = await createPivotDetail(document.querySelector("#detail"), { fields, rows, rowKey: "id", fiscalStart: "04-01" }, JSON.parse(asked.get("asked")));
document.querySelector("#title").textContent = window.grid.querySelector("table")?.getAttribute("aria-label") ?? "원본";
document.documentElement.dataset.ready = "";
