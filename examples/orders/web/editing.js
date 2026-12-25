// 셀 편집, 네 가지 저장 시점, 충돌과 자료 갱신을 본다. 모든 자료는 가상이다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columnGroups, columns, filters } from "./orders.js";

const element = (id) => document.querySelector(`#${id}`);
const message = element("message");
const say = (text) => { message.textContent = text; };
const given = new URLSearchParams(location.search);
for (const id of ["user", "when", "apply"]) {
  const select = element(id);
  select.value = given.get(id) ?? select.value;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

/** 아직 저장하지 않은 행에는 판이 없다. */
const isNew = (row) => row.version === undefined;
const EDITING = {
  // 주문 코드는 새 주문을 만들 때만 정한다.
  code: { editable: isNew, rules: { required: true, pattern: /\d{4}/, messages: { pattern: "숫자 네 자리로 입력해 주세요." } } },
  category: { editable: true },
  item: { editable: true, rules: { required: true, maxLength: 40 } },
  // 끝난 주문의 수량과 금액은 고칠 수 없다. 서버도 같은 규칙을 다시 본다.
  quantity: { editable: (row) => row.status !== "완료", rules: { required: true, min: 1, max: 999 } },
  amount: { editable: (row) => row.status !== "완료", editor: { kind: "currency", step: 1000 }, rules: { required: true, min: 0 } },
  status: { editable: true, rules: { required: true } },
  orderedOn: { editable: true, rules: { required: true } },
  buyer: { editable: true },
  contact: { editable: true },
  memo: { editable: true, editor: "textarea", rules: { maxLength: 200 } },
};

const today = () => new Date().toLocaleDateString("sv");
let grid = null;
let api = null;

async function open() {
  const [user, when, apply] = ["user", "when", "apply"].map((id) => element(id).value);
  history.replaceState(null, "", `?${new URLSearchParams({ user, when, apply })}`);
  grid?.destroy();
  grid = null;
  element("connection").setAttribute("aria-pressed", "false");
  api = createApi(user);
  grid = await createGrid(element("orders"), {
    ...api.grid,
    label: "주문",
    rowKey: "key",
    columns: columns.map((column) => ({ ...column, ...EDITING[column.key] })),
    columnGroups,
    filters,
    pageSize: 10,
    layout: { preset: "list", areas: { status: true } },
    storage: { user, menu: "editing" },
    openDetail: ({ key }) => say(`${key} 상세를 열었습니다.`),
    editing: {
      when,
      version: "version",
      save: api.save,
      check: (request, context) => (request.column === "code" ? api.checkCode(request, context) : null),
      validate: (row) => (row.category === "문구" && row.quantity > 500 ? { quantity: "문구는 한 번에 500개까지 주문합니다." } : null),
      rows: { add: true, remove: true, defaults: () => ({ category: "도서", quantity: 1, amount: 0, status: "접수", orderedOn: today() }) },
    },
    find: { regex: false },
    findCells: api.findCells,
    aggregates: { columns: { quantity: ["sum"], amount: ["sum", "avg"] }, scopes: ["result", "selected"] },
    aggregate: api.aggregate,
    live: { apply, highlight: { before: true, at: true, by: true } },
  });
  // 셀마다 저장하면 편집 막대가 없으므로 시작과 결과를 같은 자리에 알린다.
  grid.on("beforeSave", ({ changes }) => { say(`저장 중 ${changes.length}건`); });
  grid.on("save", ({ saved, failed, conflicts, waiting }) => {
    say([[saved, "저장"], [failed, "실패"], [conflicts, "충돌"], [waiting, "승인 대기"]].filter(([keys]) => keys.length > 0).map(([keys, name]) => `${name} ${keys.length}건`).join(", "));
  });
  window.grid = grid;
}

async function demo(body) {
  const response = await fetch("/api/demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error("DEMO_FAILED");
}

/** 현재 셀이 있는 저장된 행. 없으면 첫 행이다. */
function target() {
  const cell = document.querySelector("#orders td[tabindex='0']");
  const key = cell?.closest("tr")?.dataset.key;
  return key?.startsWith("ord-") ? key : document.querySelector("#orders .omgr-rows tr[data-key]")?.dataset.key;
}

function act(id, run) {
  element(id).addEventListener("click", async () => {
    try {
      await run();
    } catch {
      say("가상의 상황을 만들지 못했습니다. 화면을 새로 고쳐 주세요.");
    }
  });
}

/** 서버의 자료를 바꾸고, 알림이 온 것처럼 표에 넘긴다. */
async function pretend(request, told = true) {
  const { id, changes } = await api.pretend({ by: "가상 사용자 2", ...request });
  if (told) grid.applyChanges(changes, { id });
}

const some = (count) => 1 + Math.floor(Math.random() * count);

act("other-edit", () => pretend({ key: target(), values: { quantity: some(90), memo: "다른 사람이 고친 메모" } }));
act("other-silent", async () => {
  await pretend({ key: target(), values: { quantity: some(90), memo: "알리지 않고 고친 메모" } }, false);
  say("다른 사람이 수량과 메모를 고쳤습니다. 이 행의 수량이나 메모를 고치면 충돌합니다.");
});
act("other-add", async () => {
  const code = 2000 + (Math.floor(Date.now() / 100) % 8000);
  await pretend({ add: true, key: `ord-${code}`, values: { item: "새로 들어온 주문", quantity: some(9), amount: some(90) * 1000 } });
});
act("other-remove", () => pretend({ remove: true, key: target() }));
act("fail-save", async () => {
  await demo({ failNext: { route: "save", code: "SERVER_ERROR" } });
  say("다음 저장이 한 번 실패합니다. 표 아래에서 다시 시도할 수 있습니다.");
});
act("connection", () => {
  const cut = element("connection").getAttribute("aria-pressed") !== "true";
  element("connection").setAttribute("aria-pressed", String(cut));
  grid.setConnection(cut ? "offline" : "online");
  say(cut ? "연결이 끊긴 것으로 봅니다. 고친 값은 이어질 때까지 보관합니다." : "연결이 이어졌습니다.");
});

for (const id of ["user", "when", "apply"]) element(id).addEventListener("change", open);

// ── 편집기 14가지 ─────────────────────────────────────────────

const choices = (...names) => names.map((name, at) => ({ value: `v${at + 1}`, label: name }));
const TEAMS = ["하늘", "바다", "구름", "나무", "이슬", "별빛"].flatMap((name) => ["서울", "부산", "제주"].map((place) => `${place} ${name}팀`));

/** 1부터 5까지 눌러 고르는 편집기. `element` 안에 직접 만든다. */
const stars = {
  kind: "custom",
  open({ value, element: place, commit }) {
    let picked = value ?? 0;
    const buttons = [1, 2, 3, 4, 5].map((count) => {
      const star = document.createElement("button");
      star.type = "button";
      star.textContent = count <= picked ? "★" : "☆";
      star.setAttribute("aria-label", `${count}점`);
      star.style.cssText = "min-height: 0; padding: 0 2px; border: 0; background: none;";
      star.addEventListener("click", () => {
        picked = count;
        commit();
      });
      return star;
    });
    place.append(...buttons);
    return { value: () => picked || null, focus: () => buttons[Math.max(picked - 1, 0)].focus() };
  },
};

const editors = await createGrid(element("editors"), {
  label: "편집기 예제",
  rowKey: "id",
  rows: Array.from({ length: 6 }, (_, at) => ({
    id: `row-${at + 1}`, name: `가상 항목 ${at + 1}`, note: "첫 줄\n둘째 줄", count: 1200 * (at + 1), price: 35000 + at * 500, rate: 0.125, day: "2027-01-04",
    moment: "2027-01-04T09:30", time: "09:30", done: at % 2 === 0, state: "v1", tags: ["v1", "v2"], team: TEAMS[at], color: "#1f5fa8", score: (at % 5) + 1,
  })),
  columns: [
    { key: "name", title: "글자", editable: true, rules: { required: true }, width: 130 },
    { key: "note", title: "여러 줄", editable: true, editor: "textarea", width: 120 },
    { key: "count", title: "숫자", type: "number", format: {}, editable: true, editor: { kind: "number", step: 100 } },
    { key: "price", title: "금액", type: "number", format: { style: "currency", currency: "KRW" }, editable: true },
    { key: "rate", title: "비율", type: "number", format: { style: "percent", maximumFractionDigits: 1 }, editable: true, rules: { min: 0, max: 1 } },
    { key: "day", title: "날짜", type: "date", editable: true, width: 140 },
    { key: "moment", title: "일시", type: "date", cell: "datetime", editable: true, width: 210 },
    { key: "time", title: "시각", editable: true, editor: "time", width: 120 },
    { key: "done", title: "완료", editable: true, editor: "checkbox", width: 70 },
    { key: "state", title: "선택", type: "select", options: choices("준비", "진행", "끝"), editable: true, width: 100 },
    { key: "tags", title: "여러 선택", options: choices("긴급", "정기", "외부", "확인"), editable: true, editor: "multiselect", width: 140 },
    { key: "team", title: "자동 완성", options: TEAMS.map((name) => ({ value: name, label: name })), editable: true, editor: "autocomplete", width: 140 },
    { key: "color", title: "색", editable: true, editor: "color", width: 120 },
    { key: "score", title: "직접 만든 것", type: "number", format: (value) => "★".repeat(value ?? 0), editable: true, editor: stars, width: 130 },
  ],
  editing: true,
});
window.editors = editors;

await open();
