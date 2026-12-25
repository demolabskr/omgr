// JavaScript의 정적 검사. 실행 경로가 시험되지 않아도 틀린 이름과 쓰지 않는 코드를 찾는다. 글자의 배치는 검사하지 않는다.
const names = (text) => Object.fromEntries(text.trim().split(/\s+/).map((name) => [name, "readonly"]));

const both = names(`
  AbortController AbortSignal Blob clearInterval clearTimeout console crypto CSS DOMException Event EventTarget fetch File FormData Headers
  Intl performance queueMicrotask Request Response setInterval setTimeout structuredClone TextDecoder TextEncoder URL URLSearchParams WebAssembly
`);
const browser = names(`
  BroadcastChannel cancelAnimationFrame CanvasRenderingContext2D ClipboardEvent ClipboardItem customElements CustomEvent DataTransfer document Element EventSource FileReader getComputedStyle getSelection
  history HTMLElement Image indexedDB InputEvent IntersectionObserver KeyboardEvent localStorage location matchMedia MouseEvent MutationObserver navigator Node
  Notification PointerEvent requestAnimationFrame ResizeObserver self sessionStorage SVGElement Touch TouchEvent WebSocket WheelEvent window Worker XMLSerializer DOMParser
  addEventListener confirm crossOriginIsolated CSSFontFaceRule CSSImportRule CSSStyleRule CSSStyleSheet IDBKeyRange NodeFilter OffscreenCanvas Option Range DragEvent innerHeight innerWidth removeEventListener ShadowRoot scrollX scrollY parent postMessage
`);
const node = names("Buffer global process");

const rules = {
  "no-undef": "error",
  "no-unused-vars": ["error", { args: "after-used", argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", destructuredArrayIgnorePattern: "^_", ignoreRestSiblings: true }],
  "no-unused-private-class-members": "error",
  "no-dupe-class-members": "error",
  "no-dupe-keys": "error",
  "no-dupe-else-if": "error",
  "no-duplicate-imports": "error",
  "no-import-assign": "error",
  "no-const-assign": "error",
  "no-redeclare": "error",
  "no-self-assign": "error",
  "no-self-compare": "error",
  "no-unreachable": "error",
  "no-unsafe-finally": "error",
  "no-unsafe-negation": "error",
  "no-fallthrough": "error",
  "no-empty": ["error", { allowEmptyCatch: true }],
  "no-eval": "error",
  "no-throw-literal": "error",
  "no-useless-catch": "error",
  "no-var": "error",
  "prefer-const": ["error", { destructuring: "all" }],
  "use-isnan": "error",
  "valid-typeof": "error",
  eqeqeq: ["error", "always", { null: "ignore" }],
};

export default [
  { ignores: ["**/node_modules/", "**/dist/", "**/dist.next/", "**/build/", "**/pkg/", "**/*.ts", "**/wasm/", "bench/results/", "tests/visual/output/", "test-results/"] },
  { linterOptions: { reportUnusedDisableDirectives: "error" }, rules },
  { files: ["crates/omgr-web/js/*.js", "tools/**/*.js", "examples/**/*.js"], languageOptions: { globals: { ...both, ...browser } } },
  // 시험은 Node에서 돌면서 브라우저에 보낼 함수도 적는다. 페이지에 둔 이름은 여기서 알 수 없고, 쓰지 않는 인수는 준비 코드를 켜는 것이다.
  { files: ["tests/**/*.{js,mjs}", "bench/**/*.{js,mjs}"], languageOptions: { globals: { ...both, ...browser, ...node, } }, rules: { "no-undef": "off", "no-unused-vars": ["error", { args: "none", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true }] } },
  { files: ["crates/omgr-web/js/test/**/*.js"], languageOptions: { globals: { ...both, ...browser, ...node } } },
  { files: ["scripts/**/*.mjs", "eslint.config.mjs", "examples/**/vite.config.js"], languageOptions: { globals: { ...both, ...node } } },
];
