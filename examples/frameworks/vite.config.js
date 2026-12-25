import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

const path = (name) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  // 어느 폴더에 올려도 열린다.
  base: "./",
  plugins: [vue(), svelte()],
  resolve: {
    // 패키지로 설치한 앱에는 없어도 된다. 여기서는 저장소에서 빌드한 dist를 쓴다.
    alias: [
      { find: /^omgr$/, replacement: path("../../dist/index.js") },
      { find: /^omgr\/omgr\.css$/, replacement: path("../../dist/omgr.css") },
      { find: /^omgr\/(react|vue|svelte)$/, replacement: path("../../dist/$1.js") },
    ],
    dedupe: ["react", "react-dom", "vue", "svelte"],
  },
  server: { fs: { allow: [path("../..")] } },
  build: {
    rollupOptions: {
      input: { ...Object.fromEntries(["plain", "react", "vue", "svelte", "filter"].map((name) => [name, path(`${name}.html`)])), echarts: path("src/echarts.js") },
      // 묶지 않은 차트 예제가 정한 이름으로 불러온다.
      preserveEntrySignatures: "allow-extension",
      output: { entryFileNames: ({ name }) => (name === "echarts" ? "echarts.js" : "assets/[name]-[hash].js") },
    },
  },
});
