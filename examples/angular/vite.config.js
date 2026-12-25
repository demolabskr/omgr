import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const path = (name) => fileURLToPath(new URL(name, import.meta.url));

// 앱의 코드는 ngc가 먼저 컴파일한다. 다른 프레임워크의 예제와 같은 폴더에 놓는다.
export default defineConfig({
  base: "./",
  resolve: {
    // 패키지로 설치한 앱에는 없어도 된다. 여기서는 저장소에서 빌드한 dist를 쓴다.
    alias: [
      { find: /^omgr\/omgr\.css$/, replacement: path("../../dist/omgr.css") },
      { find: /^omgr\/angular$/, replacement: path("../../dist/angular.js") },
      { find: /^@angular\/core$/, replacement: path("node_modules/@angular/core") },
    ],
  },
  build: { outDir: "../frameworks/dist", emptyOutDir: false, rollupOptions: { input: path("angular.html") } },
});
