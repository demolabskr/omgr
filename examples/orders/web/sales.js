// 묶기와 피벗 예제가 함께 쓰는 가상 판매 자료. 같은 순번이면 언제나 같은 행이다.
export const REGIONS = ["서울", "부산", "대구", "광주", "제주"];
export const KINDS = ["도서", "문구", "생활", "전자"];
export const STATES = [{ value: "done", label: "배송 완료" }, { value: "sent", label: "배송 중" }, { value: "wait", label: "준비 중" }];
const MANAGERS = ["김하늘", "이바다", "박구름", "최나무", null];

/** 시작값이 정해진 난수. 자료가 열 때마다 같아야 견줄 수 있다. */
function dice(seed) {
  let at = seed;
  return () => {
    at = (at * 1103515245 + 12345) % 2147483648;
    return at / 2147483648;
  };
}

export function sales(count) {
  const roll = dice(20260101);
  const pick = (list) => list[Math.floor(roll() * list.length)];
  const start = Date.UTC(2025, 0, 1);
  return Array.from({ length: count }, (_, index) => {
    const price = 1000 * (3 + Math.floor(roll() * 60));
    const quantity = 1 + Math.floor(roll() * 9);
    return {
      id: `s-${String(index + 1).padStart(6, "0")}`,
      region: pick(REGIONS), kind: pick(KINDS), state: pick(STATES).value, manager: pick(MANAGERS),
      ordered: new Date(start + Math.floor(roll() * 700) * 86_400_000).toISOString().slice(0, 10),
      quantity, price, amount: price * quantity,
    };
  });
}

/** 문서의 예시: 배송이 끝난 주문 열 건 */
export const SMALL = [["서울", "도서", 3], ["서울", "문구", 2], ["부산", "도서", 1], ["부산", "문구", 4]].flatMap(([region, kind, count]) =>
  Array.from({ length: count }, () => ({ region, kind }))).map((row, index) => ({ id: `d-${index + 1}`, ...row, state: "done", manager: "김하늘", ordered: `2026-03-${String(index + 1).padStart(2, "0")}`, quantity: index + 1, price: 1000, amount: 1000 * (index + 1) }))
  .concat([{ id: "d-11", region: "서울", kind: "도서", state: "wait", manager: "이바다", ordered: "2026-04-01", quantity: 5, price: 1000, amount: 5000 }]);
