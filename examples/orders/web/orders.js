// 두 예제 화면이 함께 쓰는 주문 목록의 열과 필터

const number = new Intl.NumberFormat("ko");
const options = (...values) => values.map((value) => ({ value, label: value }));
const categories = options("도서", "문구");
const statuses = options("접수", "준비", "배송", "완료");

export const columns = [
  { key: "code", title: "주문 코드", width: 100, hideable: false },
  { key: "category", title: "분류", type: "select", options: categories, searchable: true, width: 80 },
  { key: "item", title: "품목" },
  { key: "quantity", title: "수량", type: "number", width: 80 },
  { key: "amount", title: "금액", type: "number", width: 110, format: (value) => number.format(value) },
  { key: "status", title: "상태", type: "select", options: statuses, searchable: true, width: 80, cell: { kind: "badge", tones: { 접수: "neutral", 준비: "warning", 배송: "info", 완료: "success" } } },
  { key: "orderedOn", title: "주문일", type: "date" },
  { key: "buyer", title: "구매자" },
  { key: "contact", title: "연락처" },
  { key: "memo", title: "메모", width: 180 },
];

export const columnGroups = [
  { key: "customer", title: "구매자 정보", children: ["buyer", "contact"], representative: "buyer" },
];

export const filters = [
  { key: "category", label: "분류", options: categories },
  { key: "status", label: "상태", options: statuses },
];
