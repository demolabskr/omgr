// 휴대폰 화면: 카드형 보기와 화면을 채우는 편집 창. 모든 자료는 가상이다.
// 주소의 ?sheet=on으로 마우스를 쓰는 화면에서도 편집 창을 볼 수 있다.
import { createGrid } from "omgr";
import { fields } from "./pivot-fields.js";
import { sales } from "./sales.js";

const asked = new URLSearchParams(location.search);
const editable = { manager: true, state: true, ordered: true, quantity: true };

window.orders = await createGrid(document.querySelector("#orders"), {
  label: "판매",
  rows: sales(300).map((row) => ({ ...row, memo: "" })),
  rowKey: "id",
  columns: [
    ...fields.map((column) => (editable[column.key] ? { ...column, editable: true, ...(column.key === "quantity" ? { rules: { required: true, min: 1 } } : {}) } : column)),
    { key: "memo", title: "메모", width: 200, editable: true, editor: "textarea", wrap: true },
  ],
  filters: [{ key: "state", label: "상태", options: fields.find(({ key }) => key === "state").options }],
  paging: "all",
  height: "fill",
  minHeight: 420,
  settings: {},
  cards: { title: "region", badge: "state", fields: 4 },
  editing: { when: "manual", sheet: asked.get("sheet") === "on" ? true : "auto" },
  storage: { user: "example", menu: "mobile" },
});
document.documentElement.dataset.ready = "";
