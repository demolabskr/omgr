// 차트 예제. 브라우저 처리, 서버 처리, 앱이 정한 자리와 피벗에 차트를 붙인다. 모든 자료는 가상이다.
import { createGrid, createPivot } from "omgr";
import { createChart } from "omgr/charts";
import * as engine from "/frameworks/echarts.js";
import { createApi } from "./api.js";
import { fields } from "./pivot-fields.js";
import { sales } from "./sales.js";

const asked = new URLSearchParams(location.search);
const api = createApi(asked.get("user") ?? "kim");
const rows = sales(Number(asked.get("rows") ?? 1200));
const grids = {};
const charts = {};
window.omgrExample = { grids, charts };

async function showOwn() {
  grids.own = await createGrid(document.querySelector("#own"), {
    label: "판매", rows, rowKey: "id", columns: fields, filters: [{ key: "state", label: "상태", options: fields[2].options }], conditions: true, height: 640, pageSize: 50, selection: "cells",
    grouping: {}, views: {}, exporting: { fileName: "판매" }, storage: { user: "example", menu: "charts" },
  });
  charts.own = createChart(grids.own, { engine, type: "column", x: "region", values: [{ key: "amount", kind: "sum" }] });
}

async function showBoard() {
  grids.board = await createGrid(document.querySelector("#board"), {
    label: "판매 현황", rows, rowKey: "id", columns: fields, filters: [{ key: "state", label: "상태", options: fields[2].options }], conditions: true, height: 760, pageSize: 50,
    views: {}, exporting: { fileName: "판매 현황" }, storage: { user: "example", menu: "charts-board" },
  });
  const share = { engine, numbers: "compact" };
  charts.trend = createChart(grids.board, {
    ...share, id: "trend", type: "combo", x: { key: "ordered", unit: "quarter" }, values: [{ key: "amount", kind: "sum" }, { key: "quantity", kind: "sum", axis: "right" }], lines: [{ value: 25_000_000, text: "분기 목표", goal: true }],
  });
  charts.mix = createChart(grids.board, { ...share, id: "mix", type: "column", stack: "full", x: "region", series: "kind", values: ["amount"] });
  charts.heat = createChart(grids.board, { ...share, id: "heat", place: "right", type: "heatmap", x: "region", series: "state", values: ["amount"] });
}

async function showServed() {
  const { grid, pivot } = api.sales(rows.length);
  grids.served = await createGrid(document.querySelector("#served"), {
    ...grid, label: "서버의 판매", rowKey: "id", columns: fields, conditions: true, height: 520, pageSize: 50,
  });
  charts.served = createChart(grids.served, {
    engine, place: "right", type: "line", x: { key: "ordered", unit: "quarter" }, series: "kind", values: [{ key: "amount", kind: "sum" }],
    // 피벗의 집계 함수와 같은 답을 받는다.
    load: pivot.loadPivot, refresh: Number(asked.get("refresh") ?? 0) || null,
  });
}

async function showPlaced() {
  grids.placed = await createGrid(document.querySelector("#placed"), { label: "분류별 판매", rows: rows.slice(0, 200), rowKey: "id", columns: fields, height: 340, pageSize: 50 });
  charts.placed = createChart(grids.placed, { engine, place: document.querySelector("#placed-chart"), type: "donut", x: "kind", title: "분류별 판매 건수", subtitle: "표와 떨어진 자리" });
}

async function showPivot() {
  grids.pivot = await createPivot(document.querySelector("#pivot"), {
    label: "판매 피벗", fields, rows, rowKey: "id", pivot: { rows: ["region"], columns: ["kind"], values: [{ key: "amount", kind: "sum" }] },
  });
  charts.pivot = createChart(grids.pivot, { engine, type: "bar" });
}

await Promise.all([showOwn(), showBoard(), showServed(), showPlaced(), showPivot()]);
document.documentElement.dataset.ready = "";
