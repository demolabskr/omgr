// 붙여넣기, 자동 채우기, 실행 취소, 행의 추가와 복제, 찾기와 바꾸기를 서버 없이 본다. 모든 자료는 가상이다.
import { createGrid } from "omgr";

const STATES = [{ value: "ok", label: "정상" }, { value: "check", label: "점검" }, { value: "hold", label: "보류" }];
const WEEK = ["월", "화", "수", "목", "금", "토", "일"];
const ITEMS = ["볼펜", "공책", "지우개", "파일첩", "색연필", "가위", "풀", "메모지"];

const rows = Array.from({ length: 40 }, (_, at) => ({
  id: `item-${String(at + 1).padStart(2, "0")}`,
  code: `A-${String(at + 1).padStart(3, "0")}`,
  name: `가상 ${ITEMS[at % ITEMS.length]}`,
  state: STATES[at % 3].value,
  booked: 100 + at * 5,
  counted: null,
  price: 500 + (at % 8) * 250,
  countedOn: null,
  turn: null,
  done: false,
}));

const message = document.querySelector("#message");

const grid = await createGrid(document.querySelector("#sheet"), {
  label: "재고 조정표",
  rowKey: "id",
  rows,
  pageSize: 20,
  columns: [
    // 품번은 새 행에서만 정하고 겹치지 않게 한다. 행을 복제할 때도 옮기지 않는다.
    { key: "code", title: "품번", width: 90, editable: (row) => !rows.some(({ id }) => id === row.id), rules: { required: true, unique: true } },
    { key: "name", title: "품명", width: 150, editable: true, rules: { required: true, maxLength: 30 } },
    { key: "state", title: "상태", type: "select", options: STATES, width: 90, editable: true, rules: { required: true } },
    { key: "booked", title: "장부 수량", type: "number", format: {}, width: 100, duplicate: false },
    { key: "counted", title: "실사 수량", type: "number", format: {}, width: 100, editable: true, rules: { min: 0, max: 99999 } },
    { key: "price", title: "단가", type: "number", format: { style: "currency", currency: "KRW" }, width: 110, editable: true, rules: { min: 0 } },
    { key: "countedOn", title: "실사일", type: "date", width: 130, editable: true },
    { key: "turn", title: "담당 요일", width: 100, editable: true, rules: { maxLength: 10 } },
    { key: "done", title: "확인", editor: "checkbox", editable: true, width: 70 },
  ],
  editing: {
    when: "manual",
    rows: { add: true, remove: true, defaults: () => ({ state: "ok", price: 0, done: false }) },
    fill: {
      // 요일 하나를 끌면 다음 요일로 이어 간다. null을 돌려주면 기본 규칙을 쓴다.
      rule({ column, values, count, direction }) {
        const start = WEEK.indexOf(values.at(-1));
        if (column !== "turn" || values.length !== 1 || start < 0) return null;
        const step = direction === "up" || direction === "left" ? -1 : 1;
        return Array.from({ length: count }, (_, at) => WEEK[(((start + step * (at + 1)) % 7) + 7) % 7]);
      },
    },
  },
  find: true,
  toolbar: { items: ["undo", "redo", "|", "find", "addRow", "settings"] },
  layout: { preset: "list", areas: { status: true } },
  statusItems: ["selected", "cells", "stats", "changes"],
});

grid.on("batch", ({ action, count, rows: lines }) => {
  message.textContent = `마지막 작업 이벤트: ${action}, 셀 ${count}개, 행 ${lines}개`;
});

document.querySelector("#copy-sample").addEventListener("click", () => {
  const sample = document.querySelector("#sample");
  sample.focus();
  sample.select();
  document.execCommand("copy");
  message.textContent = "복사했습니다. 품명 열의 셀을 고르고 붙여 넣어 보세요.";
});

window.grid = grid;
