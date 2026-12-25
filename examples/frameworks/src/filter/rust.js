// Rust로 만든 같은 필터. WebAssembly는 플러그인을 켤 때 내려받고, 행 전체를 한 번에 맡긴다.
import { definePlugin } from "omgr";
import init, { passing } from "../../../filter-plugin/pkg/omgr_example_filter.js";

export default definePlugin({
  id: "check.rust", version: "1.0.0", omgr: ">=0.20.0",
  setup: async () => {
    await init();
    return { filters: { digit: { label: "품번(Rust)", options: [{ value: "right", label: "맞음" }, { value: "wrong", label: "틀림" }], testAll: (rows, value) => passing(rows.map(({ code }) => code.replaceAll("\n", " ")).join("\n"), value) } } };
  },
});
