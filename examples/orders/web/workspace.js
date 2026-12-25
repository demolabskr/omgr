// 화면 구성, 툴바, 옆 패널, 보기, 우클릭 메뉴와 단축키를 한 화면에서 바꿔 본다. 모든 자료는 가상이다.
// 구성과 테마는 표를 그대로 두고 바꾸고, 조작 방식은 표를 새로 만든다.
import { createGrid, setLoadingStyle, showLoading } from "omgr";
import { createApi } from "./api.js";
import { columnGroups, columns, filters } from "./orders.js";
import { SAMPLES } from "./spinners.js";
import { createViewStore } from "./views.js";

const asked = new URLSearchParams(location.search);
const user = asked.get("user") ?? "kim";
const api = createApi(user);
const message = document.querySelector("#message");
const element = (id) => document.querySelector(`#${id}`);

const CHOICES = {
  layout: { management: "관리", list: "목록", simple: "간단히", spreadsheet: "스프레드시트", analytics: "분석", dashboard: "대시보드", compact: "좁은 화면" },
  theme: {
    "omgr-light": "밝게", "omgr-dark": "어둡게", minimal: "간결하게", "minimal-dark": "간결하게(어둡게)", enterprise: "업무용", "enterprise-dark": "업무용(어둡게)", system: "기기 설정에 맞춤",
  },
  interaction: { standard: "기본", spreadsheet: "스프레드시트", readonly: "읽기 전용", "data-entry": "입력" },
};
for (const [id, names] of Object.entries(CHOICES)) {
  element(id).append(...Object.entries(names).map(([value, label]) => new Option(label, value)));
  if (Object.hasOwn(names, asked.get(id) ?? "")) element(id).value = asked.get(id);
}

const layout = () => ({ preset: element("layout").value, title: "주문", description: "행을 누르면 오른쪽에 내용이 보입니다. 표에서 우클릭해 보세요." });

/** 서버에서 상세를 읽어 옆 패널에 그린다. */
async function renderDetail({ key }, { signal }) {
  const order = await api.loadOrder(key, { signal });
  const list = document.createElement("dl");
  list.className = "omgr-panel-values";
  for (const { key: name, title, format } of columns) {
    if (order[name] === undefined) continue;
    const [term, value] = [document.createElement("dt"), document.createElement("dd")];
    term.textContent = title;
    value.textContent = format ? format(order[name]) : String(order[name] ?? "");
    list.append(term, value);
  }
  return list;
}

let grid;

async function show() {
  grid?.destroy();
  grid = await createGrid(element("orders"), {
    ...api.grid,
    label: "주문",
    rowKey: "key",
    columns,
    columnGroups,
    filters,
    pageSize: 20,
    height: "fill",
    minHeight: 420,
    bottomGap: 24,
    storage: { user, menu: "workspace" },
    layout: layout(),
    theme: element("theme").value,
    interaction: element("interaction").value,
    settings: { theme: Object.keys(CHOICES.theme), keys: true },
    rowClick: "none",
    detailHref: ({ key }) => `./#/orders/${encodeURIComponent(key)}`,
    renderDetail,
    views: {
      store: createViewStore(user, "workspace"),
      scopes: user === "kim" ? ["private", "group", "public", "common"] : ["private", "group"],
      groups: [{ value: "team-a", label: "가상 1팀" }, { value: "team-b", label: "가상 2팀" }],
    },
    commands: {
      approve: {
        label: "승인", icon: "check",
        enabled: ({ keys }) => keys.length > 0,
        run: async ({ keys }) => {
          await new Promise((resolve) => setTimeout(resolve, 400));
          message.textContent = `${keys.length}건을 승인한 것으로 표시했습니다(가상).`;
        },
      },
    },
    toolbar: {
      show: "both",
      items: [
        { align: "start", command: "approve" }, "|", "copy", "copyWithTitles",
        { align: "end", command: "views" }, "refresh", "settings", "export", "|", "maximize", { menu: "도움", icon: "help", items: ["help", "fullscreen"] },
      ],
    },
    contextMenu: ({ area, defaults }) => (area === "cell" ? [...defaults, "|", "approve"] : defaults),
  });
  window.grid = grid;
  // 개인 설정으로 되살린 색과 표 설정에서 바꾼 색을 위쪽 선택에 맞춘다.
  const follow = () => { element("theme").value = grid.getState().layout.theme; };
  grid.on("layout", follow);
  follow();
}

element("layout").addEventListener("change", () => grid.setLayout(layout()));
element("theme").addEventListener("change", () => grid.setTheme(element("theme").value));
element("interaction").addEventListener("change", show);

// 앱 전체에 한 번 정하면 모든 표와 `showLoading`이 따른다. 여기서는 바꾼 것을 2초 동안 띄워 본다.
const { spinner, dimColor, dimOpacity, area, full, sample, html, css } = Object.fromEntries([...element("waiting").elements].filter(({ name }) => name).map((field) => [field.name, field]));
sample.append(...Object.entries(SAMPLES).map(([value, { label }]) => new Option(label, value)));
const fill = () => { ({ html: html.value, css: css.value } = SAMPLES[sample.value]); };
fill();
element("waiting").addEventListener("input", ({ target }) => {
  if (target === sample) fill();
  const custom = spinner.value === "custom";
  element("waiting").querySelector(".spinner-custom").hidden = !custom;
  element("waiting").querySelector("output").textContent = `${Math.round(dimOpacity.value * 100)}%`;
  // 적는 도중이라 HTML이 비었으면 기본 모양을 쓴다.
  const own = html.value.trim() ? { html: html.value, css: css.value } : null;
  setLoadingStyle({ spinner: custom ? own : spinner.value, dimColor: dimColor.value, dimOpacity: Number(dimOpacity.value) });
});
for (const [button, target] of [[area, () => element("orders")], [full, () => null]]) {
  button.addEventListener("click", () => {
    const finish = showLoading({ target: target() });
    setTimeout(finish, 2000);
  });
}
await show();
