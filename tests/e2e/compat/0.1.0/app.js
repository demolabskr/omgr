import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columns, filters } from "./orders.js";

const DETAIL = "#/order";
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

let api = createApi(userSelect.value);
let grid = null;
/** 화면을 바꿀 때마다 새로 만든다. 늦게 끝난 이전 화면의 작업을 구분한다. */
let screen = new AbortController();
// 복귀 상태와 고른 주문은 같은 사용자가 이 화면을 쓰는 동안 메모리에만 둔다.
let savedState = null;
let openedKey = null;

async function showList(signal) {
  listView.hidden = false;
  detailView.hidden = true;
  gridArea.replaceChildren();
  try {
    const created = await createGrid(gridArea, {
      label: "주문 목록",
      columns,
      filters,
      initialState: savedState,
      ...api.grid,
      openDetail: ({ key, state }) => {
        openedKey = key;
        savedState = state;
        location.hash = DETAIL;
      },
    });
    if (signal.aborted) created.destroy();
    else grid = created;
  } catch {
    if (!signal.aborted) gridArea.textContent = "표를 준비하지 못했습니다. 화면을 새로 고쳐 주세요.";
  }
}

async function showDetail(signal) {
  listView.hidden = true;
  detailView.hidden = false;
  detailFields.replaceChildren();
  detailFields.dataset.copy = "off";
  detailStatus.textContent = "주문을 불러오는 중입니다.";
  document.querySelector("#detail-title").focus();
  try {
    // 표 밖에서 보여 주는 값에도 같은 복사 권한을 적용한다.
    const [order, session] = await Promise.all([api.loadOrder(openedKey, { signal }), api.loadSession({ signal })]);
    if (!session.permissions.detail) throw Object.assign(new Error(), { code: "DETAIL_DENIED" });
    detailFields.dataset.copy = session.permissions.copy ? "on" : "off";
    for (const { key, title } of columns) {
      // 볼 수 없는 열은 응답에 없다. 응답 뒤에 권한이 줄었으면 세션의 열 목록으로 한 번 더 거른다.
      if (!Object.hasOwn(order, key) || !session.columns.includes(key)) continue;
      const name = document.createElement("dt");
      const value = document.createElement("dd");
      name.textContent = title;
      value.textContent = String(order[key] ?? "");
      detailFields.append(name, value);
    }
    detailStatus.textContent = "";
  } catch (error) {
    if (signal.aborted) return;
    if (error.code === "ACCESS_DENIED" || error.code === "SESSION_EXPIRED") forget();
    detailStatus.textContent = DETAIL_ERRORS[error.code] ?? "주문을 불러오지 못했습니다. 목록으로 돌아가 다시 열어 주세요.";
  }
}

/** 권한이나 사용자가 바뀌면 이전 조건, 선택과 주문을 되살리지 않는다. */
function forget() {
  savedState = null;
  openedKey = null;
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
  screen.abort();
  screen = new AbortController();
  grid?.destroy();
  grid = null;
  detailFields.replaceChildren();
  if (location.hash === DETAIL && openedKey !== null) return showDetail(screen.signal);
  // 새로 고침하면 고른 주문을 알 수 없으므로 목록에서 시작한다.
  if (location.hash === DETAIL) history.replaceState(null, "", "#/");
  return showList(screen.signal);
}

window.addEventListener("hashchange", show);

document.querySelector("#back").addEventListener("click", () => history.back());

userSelect.addEventListener("change", () => {
  // 이전 사용자의 행과 선택을 먼저 지우고 새 사용자로 처음부터 시작한다.
  grid?.revokeAccess();
  forget();
  api = createApi(userSelect.value);
  show();
});

show();
