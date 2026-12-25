// 세 예제가 함께 쓰는 자료와 옵션. 모든 자료는 가상이다.
export const PEOPLE = ["가온", "나래", "다솜", "라온"];
export const makeRows = (count = 40, from = 0) => Array.from({ length: count }, (_, at) => ({
  key: `job-${from + at + 1}`, title: `가상 업무 ${from + at + 1}`, owner: PEOPLE[(from + at) % PEOPLE.length], hours: ((from + at) * 7) % 24,
}));
export const base = { label: "업무 목록", pageSize: 10, pageSizes: [10, 30] };
export const columns = [
  { key: "title", title: "업무", flex: 1 },
  { key: "owner", title: "담당", width: 160 },
  { key: "hours", title: "시간", type: "number", width: 100 },
];
export const wide = { theme: "omgr-dark" };
