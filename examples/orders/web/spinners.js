// 다른 시스템의 스피너를 옮겨 쓰는 예. 그쪽 문서에 있는 HTML과 CSS를 그대로 넣는 자리다.
// 여기의 것은 널리 쓰이는 짜임을 본떠 새로 적은 것이다.

export const SAMPLES = {
  border: {
    label: "테두리형 (Bootstrap 방식)",
    html: '<div class="spinner-border"></div>',
    css: `.spinner-border {
  width: 2.5rem;
  height: 2.5rem;
  box-sizing: border-box;
  border: 0.3em solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: spinner-border 0.75s linear infinite;
}
@keyframes spinner-border {
  to { transform: rotate(360deg); }
}`,
  },
  chase: {
    label: "점 여러 개 (SpinKit 방식)",
    html: `<div class="chase">
  <i></i><i></i><i></i><i></i><i></i><i></i>
</div>`,
    css: `:root { --size: 40px; --color: #7a3fc4; }
.chase { position: relative; width: var(--size); height: var(--size); }
.chase i {
  position: absolute;
  inset: 0;
  animation: chase 1.8s ease-in-out infinite both;
}
.chase i::before {
  content: "";
  display: block;
  width: 25%;
  height: 25%;
  border-radius: 50%;
  background: var(--color);
}
.chase i:nth-child(2) { animation-delay: -0.15s; }
.chase i:nth-child(3) { animation-delay: -0.3s; }
.chase i:nth-child(4) { animation-delay: -0.45s; }
.chase i:nth-child(5) { animation-delay: -0.6s; }
.chase i:nth-child(6) { animation-delay: -0.75s; }
@keyframes chase {
  to { transform: rotate(360deg); }
}`,
  },
  arc: {
    label: "SVG 호 (Material 방식)",
    html: `<svg class="arc" viewBox="22 22 44 44">
  <circle cx="44" cy="44" r="20" fill="none" stroke="currentColor" stroke-width="4"></circle>
</svg>`,
    css: `.arc { display: block; width: 40px; height: 40px; animation: turn 1.4s linear infinite; }
.arc circle { stroke-linecap: round; animation: draw 1.4s ease-in-out infinite; }
@keyframes turn { to { transform: rotate(360deg); } }
@keyframes draw {
  0% { stroke-dasharray: 1 200; stroke-dashoffset: 0; }
  50% { stroke-dasharray: 100 200; stroke-dashoffset: -15; }
  100% { stroke-dasharray: 1 200; stroke-dashoffset: -125; }
}`,
  },
};
