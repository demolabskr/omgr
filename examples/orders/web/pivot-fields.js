// 피벗과 그 원본 화면이 함께 쓰는 필드. 모든 자료는 가상이다.
import { KINDS, REGIONS, STATES } from "./sales.js";

const choose = (list) => list.map((value) => ({ value, label: value }));
const money = { style: "currency", currency: "KRW" };

export const fields = [
  { key: "region", title: "지역", type: "select", options: choose(REGIONS), width: 110 },
  { key: "kind", title: "분류", type: "select", options: choose(KINDS), width: 110 },
  { key: "state", title: "상태", type: "select", options: STATES, cell: { kind: "badge", tones: { done: "success", sent: "info", wait: "warning" } }, group: { order: ["wait", "sent", "done"] }, width: 120 },
  { key: "manager", title: "담당", width: 110 },
  { key: "ordered", title: "주문일", type: "date", cell: "date", width: 130 },
  { key: "quantity", title: "수량", type: "number", width: 100 },
  { key: "price", title: "단가", type: "number", format: money, width: 120 },
  { key: "amount", title: "금액", type: "number", format: money, width: 140 },
];

/** 문서의 예시: 배송이 끝난 주문의 지역별, 분류별 건수 */
export const pivot = { rows: ["region"], columns: ["kind"], values: [{ kind: "rows" }], filters: [{ key: "state", values: ["done"] }] };

export const detailHref = ({ state, spot }) => {
  const asked = new URLSearchParams(location.search);
  asked.set("asked", JSON.stringify({ state, spot }));
  return `./pivot-detail.html?${asked}`;
};
