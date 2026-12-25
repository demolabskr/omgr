// 피벗. 위는 브라우저가, 아래는 서버가 집계한다. 모든 자료는 가상이다.
import { createPivot } from "omgr";
import { createApi } from "./api.js";
import { detailHref, fields, pivot } from "./pivot-fields.js";
import { sales, SMALL } from "./sales.js";

const pivots = {};
window.pivots = pivots;
const asked = new URLSearchParams(location.search);
const rows = asked.has("small") ? SMALL : sales(Number(asked.get("rows") ?? 1200));
const choices = document.querySelector("#choices");
const told = document.querySelector("#told");
if (asked.has("open")) choices.elements.open.value = asked.get("open");

async function show() {
  pivots.own?.destroy();
  told.textContent = "";
  const { open } = Object.fromEntries(new FormData(choices));
  pivots.own = await createPivot(document.querySelector("#own"), {
    label: "판매 피벗", fields, rows, rowKey: "id", pivot: asked.has("empty") ? {} : pivot, panel: "open", fiscalStart: "04-01",
    detail: { open, href: detailHref }, views: {}, storage: { user: "example", menu: "pivot" }, exporting: { fileName: "판매 피벗" },
  });
  pivots.own.on("detail", ({ row, column, value }) => {
    told.textContent = [...row, ...column].map(({ text }) => text).concat(`${value.title} ${value.text}`).join(" · ");
  });
}

choices.addEventListener("change", show);

const api = createApi(asked.get("user") ?? "kim");
const size = Number(asked.get("served") ?? rows.length);

async function showServed() {
  pivots.served = await createPivot(document.querySelector("#served"), {
    ...api.sales(size).pivot, label: "서버의 판매 피벗", fields, rowKey: "id", fiscalStart: "04-01", detail: { open: "below" },
    pivot: { rows: ["region", "kind"], columns: [{ key: "ordered", unit: "quarter" }], values: [{ key: "amount", kind: "sum" }] },
  });
}

await Promise.all([show(), showServed()]);
document.documentElement.dataset.ready = "";
