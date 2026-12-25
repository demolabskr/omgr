// 인쇄 예제. 하나는 서버가, 하나는 브라우저가 자료를 처리한다. 모든 자료는 가상이다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columns, filters } from "./orders.js";

const user = new URLSearchParams(location.search).get("user") ?? "kim";
const api = createApi(user);

const orders = await createGrid(document.querySelector("#orders"), {
  ...api.grid,
  label: "주문 목록",
  rowKey: "key",
  columns: columns.map((column) => (column.key === "code" ? { ...column, pin: "left" } : column)),
  filters,
  pageSize: 30,
  height: 420,
  jobs: api.jobs,
  storage: { user, menu: "print-orders" },
  presets: true,
  // 서버가 준 답으로 대상을 정하고 인쇄할 행도 서버에서 받는다. `send`는 인쇄물 대신 엑셀 파일을 만드는 작업을 흉내 낸다.
  printing: { ...api.printing, maxRows: 1000, send: (request, context) => api.sendPrint(request, context) },
});

const PLACES = ["가상 1동", "가상 2동", "가상 3동"];
const ITEMS = ["소화기", "비상등", "출입문", "환기구", "배전반", "계단 난간", "창문 잠금", "안내 표지"];
const LONG = "표면에 긁힌 자국이 있어 사진을 남겼습니다. 사용에는 지장이 없으나 다음 점검에서 같은 자리를 다시 확인하고, 자국이 커졌으면 교체를 신청합니다. ";
const checks = PLACES.flatMap((place, at) => ITEMS.flatMap((item, order) => [1, 2, 3].map((floor) => ({
  id: `${at}-${order}-${floor}`, place, item: `${floor}층 ${item}`, checkedOn: `2026-10-${String(1 + ((at * 7 + order + floor) % 28)).padStart(2, "0")}`,
  result: (at + order * 3 + floor) % 7 === 0 ? "조치 필요" : "이상 없음",
  note: (at + order * 3 + floor) % 7 === 0 ? LONG.repeat(3).trim() : "",
}))));

const list = await createGrid(document.querySelector("#checks"), {
  rows: checks, rowKey: "id", label: "시설 점검표", height: 360, pageSize: 100,
  columns: [
    { key: "place", title: "장소", width: 100 },
    { key: "item", title: "점검 항목", width: 140 },
    { key: "checkedOn", title: "점검일", type: "date", width: 110 },
    { key: "result", title: "결과", width: 100 },
    { key: "note", title: "비고", width: 320 },
  ],
  // 화면에는 옅게, 종이에는 반드시 넣는다.
  watermark: { user: "점검 담당", company: "가상 시설", screen: "{user}", print: { text: "{company} · {user} · {date}", required: true } },
  printing: {
    title: "10월 시설 점검표", subtitle: "조치가 필요한 항목은 비고를 확인합니다.",
    breakBefore: (row, before) => row.place !== before.place,
    header: { left: "{company}", right: "{date} {time}" }, footer: { center: "{page} / {pages}", right: "{user}" },
  },
});

window.omgrExample = { grids: { orders, checks: list } };
