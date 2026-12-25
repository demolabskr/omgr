// 쪽을 넘기지 않는 두 목록. 위는 필요한 구간만 서버에서 받고 아래는 브라우저가 모두 갖는다.
// 주소의 ?paging=infinite나 ?paging=cursor로 위의 목록을 이어 불러오는 방식으로 바꿔 볼 수 있다. 모든 자료는 가상이다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columns } from "./orders.js";

const asked = new URLSearchParams(location.search);
const api = createApi(asked.get("user") ?? "kim");

const PINS = { code: "left", amount: "right" };

window.orders = await createGrid(document.querySelector("#orders"), {
  ...api.grid,
  label: "전체 주문",
  rowKey: "key",
  columns: columns.map((column) => ({ ...column, pin: PINS[column.key], ...(column.key === "code" ? { width: 120 } : {}) })),
  paging: ["infinite", "cursor"].find((name) => name === asked.get("paging")) ?? "all",
  height: 480,
  summaryRows: [{ id: "sum", label: "합계" }],
});

const WORK = ["화면 점검", "문서 정리", "자료 확인", "일정 조율", "배포 준비"];
const count = Number(asked.get("rows") ?? 100_000);
const days = Array.from({ length: 40 }, (_, day) => day + 1);

const rows = Array.from({ length: count }, (_, index) => {
  const row = {
    key: `rec-${index + 1}`,
    title: `${WORK[index % WORK.length]} ${index + 1}`,
    note: index % 7 === 0 ? "여러 줄로 적은 가상 메모입니다. 높이가 다른 행도 같은 자리에서 이어서 볼 수 있습니다." : "짧은 메모",
  };
  for (const day of days) row[`d${day}`] = (index * 7 + day * 13) % 9;
  return row;
});

window.records = await createGrid(document.querySelector("#records"), {
  label: "10만 건",
  rowKey: "key",
  rows,
  paging: "all",
  height: 480,
  columns: [
    { key: "title", title: "업무", width: 180, pin: { side: "left", required: true }, searchable: true },
    { key: "note", title: "메모", width: 220 },
    ...days.map((day) => ({ key: `d${day}`, title: `${day}일`, type: "number", width: 88 })),
  ],
  summaryRows: [{
    id: "sum", label: "합계",
    cells: ({ rows: found }) => {
      const sums = Object.fromEntries(days.map((day) => [`d${day}`, 0]));
      for (const row of found) for (const key in sums) sums[key] += row[key];
      return sums;
    },
  }],
});
