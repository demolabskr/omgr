// 두 예제 화면이 함께 쓰는 주문 목록의 열과 필터

const number = new Intl.NumberFormat("ko");
const options = (...values) => values.map((value) => ({ value, label: value }));

export const columns = [
  { key: "code", title: "주문 코드", width: 100, sortable: true },
  { key: "category", title: "분류", width: 80, sortable: true },
  { key: "item", title: "품목", sortable: true },
  { key: "quantity", title: "수량", width: 80, align: "end", sortable: true },
  { key: "amount", title: "금액", width: 110, align: "end", sortable: true, format: (value) => number.format(value) },
  { key: "status", title: "상태", width: 80, sortable: true },
  { key: "orderedOn", title: "주문일", sortable: true },
  { key: "buyer", title: "구매자", sortable: true },
  { key: "contact", title: "연락처" },
  { key: "memo", title: "메모", width: 180 },
];

export const filters = [
  { key: "category", label: "분류", options: options("도서", "문구") },
  { key: "status", label: "상태", options: options("접수", "준비", "배송", "완료") },
];
