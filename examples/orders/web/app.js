import { createGrid, showLoading } from "omgr";
import { createApi } from "./api.js";
import { columnGroups, columns, filters } from "./orders.js";

/** 주문마다 주소가 있어 새로 고침, 새 탭과 주소 복사를 쓸 수 있다. 행 키가 주소에 남으므로 개인정보는 키로 쓰지 않는다. */
const detailHref = ({ key }) => `#/orders/${encodeURIComponent(key)}`;

function routeKey() {
  const [, key] = /^#\/orders\/([^/]+)$/.exec(location.hash) ?? [];
  try {
    return key === undefined ? null : decodeURIComponent(key);
  } catch {
    return null;
  }
}

/** 상세 화면의 묶음. 품목, 상태와 금액은 맨 위에 따로 보여 준다. */
const DETAIL_GROUPS = [
  { title: "주문 정보", keys: ["code", "orderedOn", "category", "quantity"] },
  { title: "구매자", keys: ["buyer", "contact"] },
  { title: "메모", keys: ["memo"], wide: true },
];
const DETAIL_ERRORS = {
  ACCESS_DENIED: "이 주문을 볼 권한이 없습니다.",
  DETAIL_DENIED: "이 주문의 상세를 볼 수 없습니다.",
  SESSION_EXPIRED: "로그인이 만료됐습니다.",
};

const userSelect = document.querySelector("#user");
const listView = document.querySelector("#list-view");
const detailView = document.querySelector("#detail-view");
const gridArea = document.querySelector("#orders");
const detailStatus = document.querySelector("#detail-status");
const detailFields = document.querySelector("#detail-fields");

// 새 탭에서도 같은 사용자로 열리도록 예제의 사용자를 주소에 둔다. 실제 시스템에서는 로그인이 이 일을 한다.
userSelect.value = new URLSearchParams(location.search).get("user") ?? userSelect.value;
if (userSelect.selectedIndex < 0) userSelect.selectedIndex = 0;
let api = createApi(userSelect.value);
let grid = null;
/** 화면을 바꿀 때마다 새로 만든다. 늦게 끝난 이전 화면의 작업을 구분한다. */
let screen = new AbortController();
// 복귀 상태는 같은 사용자가 이 화면을 쓰는 동안 메모리에만 둔다.
let savedState = null;
/** 목록에서 상세를 열었으면 돌아갈 때 방문 기록을 쓴다. 주소로 바로 열었으면 앞 화면이 이 앱이 아닐 수 있다. */
let cameFromList = false;

async function showList(signal) {
  listView.hidden = false;
  detailView.hidden = true;
  gridArea.replaceChildren();
  try {
    const created = await createGrid(gridArea, {
      label: "주문 목록",
      columns,
      columnGroups,
      filters,
      // 열 배치와 행 높이를 사용자마다 기억한다.
      storage: { user: userSelect.value, menu: "orders" },
      settings: { theme: ["omgr-light", "omgr-dark", "system"] },
      initialState: savedState,
      ...api.grid,
      // 서버가 정규식을 받지 않는다.
      find: { regex: false },
      findCells: api.findCells,
      detailHref,
      openDetail: ({ key, state }) => {
        savedState = state;
        cameFromList = true;
        location.hash = detailHref({ key });
      },
    });
    if (signal.aborted) created.destroy();
    else grid = created;
  } catch {
    if (!signal.aborted) gridArea.textContent = "표를 준비하지 못했습니다. 화면을 새로 고쳐 주세요.";
  }
}

function element(tag, className, ...children) {
  const created = document.createElement(tag);
  if (className) created.className = className;
  created.append(...children);
  return created;
}

/** 볼 수 있는 열만 그린다. 값이 하나도 없는 묶음은 제목도 만들지 않는다. */
function renderOrder(order, visible) {
  const text = (key) => {
    const value = order[key] ?? "";
    return value === "" ? "없음" : String(visible.get(key).format?.(value) ?? value);
  };
  const field = (key) => element("div", "", element("dt", "", visible.get(key).title), element("dd", "", text(key)));

  const summary = element("header", "detail-summary");
  if (visible.has("item")) summary.append(element("h2", "", text("item")));
  if (visible.has("status")) summary.append(element("span", "detail-badge", text("status")));
  if (visible.has("amount")) summary.append(element("dl", "detail-amount", field("amount")));

  const groups = DETAIL_GROUPS.flatMap(({ title, keys, wide }) => {
    const shown = keys.filter((key) => visible.has(key));
    if (shown.length === 0) return [];
    // 메모처럼 항목이 하나뿐인 묶음은 제목이 곧 항목 이름이다.
    const body = wide ? element("p", "", text(shown[0])) : element("dl", "", ...shown.map(field));
    return [element("section", wide ? "detail-wide" : "", element("h3", "", title), body)];
  });
  return [summary, element("div", "detail-groups", ...groups)];
}

async function showDetail(key, signal, leave) {
  // 목록에서 왔으면 답이 올 때까지 목록을 뒤에 남긴다. 먼저 비우면 막 뒤로 비칠 것이 없다.
  const enter = () => {
    leave();
    listView.hidden = true;
    detailView.hidden = false;
    detailFields.replaceChildren();
  };
  if (!grid) enter();
  detailFields.dataset.copy = "off";
  detailStatus.textContent = "";
  // 화면 전체가 바뀌는 조회이므로 전체를 덮는다.
  const finish = showLoading({ text: "주문을 불러오는 중입니다." });
  signal.addEventListener("abort", finish);
  try {
    // 표 밖에서 보여 주는 값에도 같은 복사 권한을 적용한다.
    const [order, session] = await Promise.all([api.loadOrder(key, { signal }), api.loadSession({ signal })]);
    if (signal.aborted) return;
    if (grid) enter();
    if (!session.permissions.detail) throw Object.assign(new Error(), { code: "DETAIL_DENIED" });
    detailFields.dataset.copy = session.permissions.copy ? "on" : "off";
    // 볼 수 없는 열은 응답에 없다. 응답 뒤에 권한이 줄었으면 세션의 열 목록으로 한 번 더 거른다.
    const visible = columns.filter(({ key }) => Object.hasOwn(order, key) && session.columns.includes(key));
    detailFields.append(...renderOrder(order, new Map(visible.map((column) => [column.key, column]))));
    detailStatus.textContent = "";
  } catch (error) {
    if (signal.aborted) return;
    if (grid) enter();
    if (error.code === "ACCESS_DENIED" || error.code === "SESSION_EXPIRED") forget();
    detailStatus.textContent = DETAIL_ERRORS[error.code] ?? "주문을 불러오지 못했습니다. 목록으로 돌아가 다시 열어 주세요.";
  } finally {
    finish();
    if (!signal.aborted) document.querySelector("#detail-title").focus();
  }
}

/** 권한이나 사용자가 바뀌면 이전 조건과 선택을 되살리지 않는다. */
function forget() {
  savedState = null;
}

for (const type of ["copy", "cut", "dragstart"]) {
  document.addEventListener(type, (event) => {
    const touched = detailFields.contains(event.target) || document.getSelection()?.containsNode(detailFields, true);
    if (detailFields.dataset.copy === "on" || !touched) return;
    event.preventDefault();
    detailStatus.textContent = "이 주문은 복사할 수 없습니다.";
  });
}

gridArea.addEventListener("omgr-statechange", (event) => {
  if (event.detail.status === "denied") forget();
});

function show() {
  // 뒤로 가기로 이전 사용자의 주소가 돌아와도 지금 사용자를 유지한다.
  history.replaceState(null, "", `?user=${encodeURIComponent(userSelect.value)}${location.hash || "#/"}`);
  screen.abort();
  screen = new AbortController();
  const leave = () => {
    grid?.destroy();
    grid = null;
  };
  const key = routeKey();
  if (key !== null) return showDetail(key, screen.signal, leave);
  leave();
  detailFields.replaceChildren();
  cameFromList = false;
  return showList(screen.signal);
}

window.addEventListener("hashchange", show);

document.querySelector("#back").addEventListener("click", () => {
  if (cameFromList) history.back();
  else location.hash = "#/";
});

userSelect.addEventListener("change", () => {
  // 이전 사용자의 행과 선택을 먼저 지우고 새 사용자로 처음부터 시작한다.
  grid?.revokeAccess();
  forget();
  api = createApi(userSelect.value);
  history.replaceState(null, "", `?user=${encodeURIComponent(userSelect.value)}#/`);
  show();
});

show();
