// 플러그인이 더한 셀, 필터, 정렬, 명령, 검증과 파일 형식을 켜고 끈다. 모든 자료는 가상이다.
import { createGrid, definePlugin } from "omgr";

const SIZES = ["소", "중", "대", "특대"];
const rows = Array.from({ length: 24 }, (_, at) => ({
  id: `it-${at + 1}`, name: `가상 상자 ${at + 1}`, size: SIZES[(at * 3) % 4], score: (at * 2) % 6, price: 1000 + ((at * 370) % 5000), code: `B${100 + at}`,
}));

/** 별점. 셀, 편집기와 필터를 더한다. */
const stars = definePlugin({
  id: "sample.stars", version: "1.0.0", omgr: "^0.21.0",
  setup: ({ settings }) => {
    const draw = (element, { value, options }) => {
      const most = options.max ?? settings.max ?? 5;
      element.textContent = "★".repeat(value) + "☆".repeat(Math.max(most - value, 0));
      element.setAttribute("role", "img");
      element.setAttribute("aria-label", `${most}점 가운데 ${value}점`);
      return element;
    };
    return {
      cells: { stars: { mount: draw, update: draw } },
      filters: {
        good: { label: "평가", options: [{ value: "3", label: "3점 이상" }, { value: "5", label: "5점" }], test: (row, value) => row.score >= Number(value) },
      },
    };
  },
});

/** 크기 순서와 품번 규칙. 어떤 표에서도 쓸 수 있는 함수만 있다. */
const rules = definePlugin({
  id: "sample.rules", version: "1.0.0", omgr: "^0.21.0",
  setup: () => ({
    functions: {
      size: (one, other) => SIZES.indexOf(one) - SIZES.indexOf(other),
      code: (value) => (/^B\d{3}$/.test(value) ? null : "품번은 B와 숫자 세 자리입니다."),
    },
  }),
});

/** 별점에 기댄다. 별점을 끄려면 이것부터 꺼야 한다. */
const report = definePlugin({
  id: "sample.report", version: "1.0.0", omgr: "^0.21.0", requires: { "sample.stars": "^1.0.0" },
  setup: ({ grid }) => ({
    commands: {
      best: {
        label: "최고점 보기",
        run: () => {
          grid.setFilter("sample.stars/good", "5");
        },
      },
    },
    toolbar: ["best"], menu: ["best"],
  }),
});

const cell = (value) => String(value ?? "").replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/g, " ");

/** 마크다운 표. 내보내기와 가져오기 창에 형식 하나를 더한다. */
const markdown = definePlugin({
  id: "sample.markdown", version: "1.0.0", omgr: "^0.21.0",
  setup: () => ({
    files: {
      table: {
        label: "마크다운 표", extension: "md", type: "text/markdown",
        write: ({ columns, rows }) => {
          const line = (cells) => `| ${cells.map(cell).join(" | ")} |`;
          return [line(columns.map(({ title }) => title)), line(columns.map(({ type }) => (type === "number" ? "---:" : "---"))), ...rows.map(line)].join("\n") + "\n";
        },
        read: async (file) => {
          const lines = (await file.text()).split(/\r?\n/).filter((line) => line.trim().startsWith("|"));
          const cells = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map((text) => text.trim().replace(/\\([\\|])/g, "$1"));
          const [headers, , ...rows] = lines.map(cells);
          return { headers, rows };
        },
      },
    },
  }),
});

const grid = await createGrid(document.querySelector("#grid"), {
  label: "상자 목록", rowKey: "id", rows, pageSize: 10, pageSizes: [10, 30], layout: "list",
  plugins: [stars, rules, report, markdown],
  columns: [
    { key: "name", title: "이름", flex: 1, import: {} },
    { key: "code", title: "품번", width: 110, editable: true, import: { identifier: true, required: true }, rules: { required: true, validate: "sample.rules/code" } },
    { key: "size", title: "크기", width: 90, compare: "sample.rules/size" },
    { key: "score", title: "평가", type: "number", align: "start", width: 130, cell: { kind: "sample.stars/stars", max: 5 } },
    { key: "price", title: "단가", type: "number", format: { style: "currency", currency: "KRW" }, width: 120 },
  ],
  editing: { when: "manual", rows: { add: true } }, exporting: true, importing: { key: "code", modes: ["update", "append"] },
});

const NAMES = { "sample.stars": "별점", "sample.rules": "크기 순서와 품번 규칙", "sample.report": "최고점 단추", "sample.markdown": "마크다운 파일" };
const message = document.querySelector("#message");
const list = document.querySelector("#plugins");

function render() {
  list.replaceChildren(...grid.getPlugins().map(({ id, status, uses, requiredBy }) => {
    const item = document.createElement("li");
    const label = document.createElement("label");
    const input = document.createElement("input");
    Object.assign(input, { type: "checkbox", checked: status === "active", id: `plugin-${id}` });
    input.addEventListener("change", async () => {
      try {
        await (input.checked ? grid.enablePlugin(id) : grid.disablePlugin(id));
        message.textContent = `${NAMES[id]}: ${input.checked ? "켰습니다" : "껐습니다"}.`;
      } catch (error) {
        message.textContent = error.code === "PLUGIN_IN_USE" ? `${requiredBy.map((name) => NAMES[name]).join(", ")}이(가) 쓰고 있어 끄지 못했습니다.`
          : error.code === "PLUGIN_MISSING" ? "먼저 필요한 플러그인을 켜 주세요." : "바꾸지 못했습니다.";
      }
      render();
    });
    label.append(input, ` ${NAMES[id]}`);
    item.append(label, uses.length > 0 ? ` (열 옵션 ${uses.length}곳에서 사용)` : "");
    return item;
  }));
}
render();
window.grid = grid;
document.documentElement.dataset.ready = "";
