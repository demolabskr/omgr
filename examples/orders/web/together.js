// 두 사용자가 같은 주문을 함께 보고 고친다. 연결, 잠금과 접속자는 예제 서버가 맡는다. 모든 자료는 가상이다.
import { createGrid, followEvents, followSocket } from "omgr";
import { createApi, randomId } from "./api.js";
import { columns, filters } from "./orders.js";

const element = (id) => document.querySelector(`#${id}`);
const given = new URLSearchParams(location.search);
const settings = Object.fromEntries(["lock", "when", "wire"].map((id) => {
  const select = element(id);
  select.value = given.get(id) ?? select.value;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
  return [id, select.value];
}));
const SHOWN = ["code", "category", "item", "quantity", "amount", "status", "memo"];
const EDITING = {
  category: { editable: true }, item: { editable: true, rules: { required: true } }, memo: { editable: true },
  quantity: { editable: (row) => row.status !== "완료", rules: { required: true, min: 1, max: 999 } }, status: { editable: true },
};
const STATES = { connecting: "연결하는 중", online: "이어짐", waiting: "다시 잇는 중", stopped: "끊음" };
const sides = {};
window.omgrExample = { sides };

function open(section) {
  const { user } = section.dataset;
  const api = createApi(user);
  // 한 사람이 여러 탭을 열 수 있으므로 화면마다 이름을 붙인다.
  const live = api.live(randomId());
  const side = { user, live, link: null, grid: null };
  sides[user] = side;
  const scope = settings.lock === "status" ? ({ row }) => `status:${row.status}` : settings.lock;
  const share = (state) => (settings.wire === "socket" ? side.link?.send({ presence: state }) ?? false : live.share(state));

  side.connect = () => {
    const follow = settings.wire === "socket" ? followSocket : followEvents;
    side.link = follow(side.grid, live.url(settings.wire), { resume: true, retry: { first: Number(given.get("retry") ?? 1000) } });
  };
  return createGrid(section.querySelector(".grid"), {
    ...api.grid,
    label: `${user}의 주문`, rowKey: "key", filters, pageSize: 10, checkboxes: false, conditions: false, exporting: null, settings: false,
    columns: columns.filter(({ key }) => SHOWN.includes(key)).map((column) => ({ ...column, ...EDITING[column.key] })),
    layout: { preset: "list", areas: { status: true } }, statusItems: ["cells", "changes", "connection"], storage: null,
    editing: {
      when: settings.when, version: "version", save: live.save,
      lock: settings.lock === "none" ? null : { scope, idle: Number(given.get("idle") ?? 300_000), acquire: live.acquire, renew: live.renew, release: live.release },
    },
    presence: { share: ["cell", "editing", "range"], send: share },
  }).then((grid) => {
    side.grid = grid;
    side.connect();
    const note = section.querySelector("[data-state]");
    setInterval(() => {
      const text = STATES[side.link.state];
      if (note.textContent !== text) note.textContent = text;
    }, 200);
    const cut = section.querySelector("[data-action='cut']");
    cut.addEventListener("click", () => {
      const off = cut.getAttribute("aria-pressed") !== "true";
      cut.setAttribute("aria-pressed", String(off));
      // 네트워크가 끊긴 것을 흉내 낸다. 앱이 그만두는 것과 달리 표는 끊긴 상태로 남는다.
      if (off) {
        side.link();
        grid.setConnection("offline");
      } else {
        grid.setConnection("online");
        side.connect();
      }
    });
  });
}

// `?only=kim`이면 한 사람의 화면만 둔다. 다른 창에서 다른 사람으로 열어 볼 때 쓴다.
const only = given.get("only");
if (only) {
  const [first, ...rest] = document.querySelectorAll("[data-user]");
  for (const section of rest) section.remove();
  first.dataset.user = only;
  first.querySelector("h2").textContent = only;
}

for (const id of ["lock", "when", "wire"]) element(id).addEventListener("change", () => {
  location.search = new URLSearchParams({ ...Object.fromEntries(given), ...Object.fromEntries(["lock", "when", "wire"].map((name) => [name, element(name).value])) });
});

element("flood").addEventListener("click", async ({ currentTarget: button }) => {
  const api = createApi("lee");
  const keys = [...document.querySelector("[data-user]").querySelectorAll(".omgr-rows tr[data-key]")].map((row) => row.dataset.key);
  try {
    for (let at = 0; at < 100; at += 1) await api.pretend({ by: "가상 사용자 3", key: keys[at % keys.length], values: { quantity: 1 + Math.floor(Math.random() * 90) } });
  } catch {
    // 내부망에 띄울 때는 시험용 주소를 막아 두기도 한다.
    button.disabled = true;
    button.textContent = "이 주소에서는 시험용 변경을 만들 수 없음";
  }
});

await Promise.all([...document.querySelectorAll("[data-user]")].map(open));
document.documentElement.dataset.ready = "";
