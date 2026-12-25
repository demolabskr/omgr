// 변수의 이름과 묶음. 묶음은 docs/appearance.md의 «꾸밈 변수»와 맞춘다.
// kind가 color, shadow와 colors면 라이트와 다크를 따로 정하고, 나머지는 함께 정한다.

const colors = (list) => list.map(([key, label, hint]) => ({ key, label, hint, kind: "color" }));
const TONES = [["neutral", "중립"], ["info", "정보"], ["success", "성공"], ["warning", "주의"], ["danger", "위험"]];
const LINES = [["solid", "실선"], ["dashed", "파선"], ["dotted", "점선"], ["double", "겹선"], ["none", "없음"]];
const WEIGHTS = [["300", "300 가늘게"], ["400", "400 보통"], ["500", "500 조금 굵게"], ["600", "600 굵게"], ["700", "700 더 굵게"], ["800", "800 아주 굵게"]];

export const FONTS = [
  ["system-ui, -apple-system, \"Segoe UI\", \"Apple SD Gothic Neo\", \"Malgun Gothic\", sans-serif", "기기의 기본 글꼴"],
  ["\"Apple SD Gothic Neo\", \"Malgun Gothic\", \"Noto Sans KR\", sans-serif", "고딕"],
  ["\"AppleMyungjo\", \"Batang\", \"Noto Serif KR\", serif", "명조"],
  ["ui-monospace, Menlo, Consolas, \"D2Coding\", monospace", "고정폭"],
  ["inherit", "상위 화면의 글꼴"],
];

export const FAMILIES = { "omgr-light": "기본", minimal: "간결하게", enterprise: "업무용", spreadsheet: "스프레드시트", modern: "여유 있게", unstyled: "꾸밈 없음" };
export const SIDE_NAMES = { light: "라이트", dark: "다크" };

const GROUPS = [
  ["색상", colors([
    ["background", "바탕"], ["text", "글자"], ["muted", "보조 글자"], ["accent", "강조", "단추, 연결, 초점"], ["accent-text", "강조 위의 글자"],
    ["notice", "안내 상자"], ["warning", "주의 글자"], ["mark", "찾은 글자의 바탕"],
    ...TONES.flatMap(([tone, name]) => [[`tone-${tone}-bg`, `${name} 배지`], [`tone-${tone}-text`, `${name} 배지의 글자`]]),
    ...Array.from({ length: 6 }, (_, index) => [`ref-${index}`, `수식 참조 ${index + 1}`]),
  ])],
  ["글꼴", [
    { key: "font", label: "글꼴", kind: "font" },
    { key: "font-size", label: "글자 크기", kind: "size", min: 10, max: 20 },
    { key: "font-weight", label: "글자 굵기", kind: "choice", options: WEIGHTS },
    { key: "line-height", label: "줄 간격", kind: "ratio", min: 1, max: 2.2, step: 0.05 },
  ]],
  ["셀", [
    { key: "cell-x", label: "좌우 여백", kind: "size", min: 0, max: 32 },
    { key: "cell-align", label: "세로 정렬", kind: "choice", options: [["top", "위"], ["middle", "가운데"], ["bottom", "아래"]] },
  ]],
  ["머리글", [
    ...colors([["head", "머리글 바탕"], ["head-text", "머리글 글자"], ["sort-icon", "정렬 아이콘"]]),
    { key: "head-weight", label: "머리글 굵기", kind: "choice", options: WEIGHTS },
    { key: "head-height", label: "머리글 높이", kind: "size", min: 20, max: 80 },
  ]],
  ["행", colors([["stripe", "교차 배경"], ["hover", "마우스를 올린 행"], ["selected", "선택한 행"], ["cell-selected", "선택한 셀"]])],
  ["계층", [
    { key: "indent", label: "들여쓰기", kind: "size", min: 0, max: 48 },
    ...colors([["tree-line", "연결선"], ["tree-icon", "폴더와 문서 아이콘"]]),
    ...[1, 2, 3].flatMap((level) => [
      ...colors([[`level-${level}-background`, `${level}단계 바탕`], [`level-${level}-text`, `${level}단계 글자`]]),
      { key: `level-${level}-weight`, label: `${level}단계 굵기`, kind: "choice", options: WEIGHTS },
      { key: `level-${level}-size`, label: `${level}단계 글자 크기`, kind: "size", min: 10, max: 24 },
      { key: `level-${level}-height`, label: `${level}단계 높이`, kind: "size", min: 20, max: 80 },
    ]),
  ]],
  ["테두리", [
    ...colors([["border", "가로선과 바깥선"], ["column-border", "세로선"], ["row-border", "행 사이의 선", "간결하게(minimal)에서만"]]),
    { key: "border-width", label: "선 두께", kind: "size", min: 0, max: 4 },
    { key: "border-style", label: "선 모양", kind: "choice", options: LINES },
    { key: "radius", label: "모서리", kind: "size", min: 0, max: 20 },
  ]],
  ["아이콘", [
    ...colors([["icon", "아이콘"], ["pin-icon", "고정 표시"]]),
    { key: "icon-size", label: "아이콘 크기", kind: "size", min: 6, max: 24 },
  ]],
  ["페이지 이동", [
    { key: "pager-size", label: "단추 크기", kind: "size", min: 20, max: 60 },
    { key: "pager-gap", label: "단추 사이", kind: "size", min: 0, max: 24 },
    { key: "pager-align", label: "위치", kind: "choice", options: [["flex-start", "왼쪽"], ["center", "가운데"], ["flex-end", "오른쪽"]] },
  ]],
  ["입력과 단추", [
    ...colors([["control", "입력 바탕"], ["control-border", "입력 테두리"], ["danger", "오류"]]),
    { key: "control-height", label: "입력 높이", kind: "size", min: 20, max: 60 },
    { key: "gap", label: "요소 사이", kind: "size", min: 0, max: 24 },
  ]],
  ["스크롤 막대", [
    { key: "scrollbar-width", label: "너비", kind: "choice", options: [["auto", "기본"], ["thin", "얇게"], ["none", "숨김"]] },
    { key: "scrollbar", label: "막대와 바닥의 색", kind: "colors", hint: "예: #8794a1 #eef1f4" },
  ]],
  ["상태 표시", colors([["state-text", "상태 문구"], ["loading", "진행 표시"], ["skeleton", "불러올 자리"], ["dim-color", "불러오는 막"], ["dim-disc", "스피너 바탕"]]).concat({ key: "dim-opacity", label: "막의 짙기", kind: "ratio", min: 0, max: 1, step: 0.05 })],
  ["고정 영역과 그림자", [
    ...colors([["pin-background", "고정한 열의 바탕"], ["pin-border", "고정한 열의 경계"], ["pin-shadow", "고정한 열의 그림자"]]),
    { key: "shadow", label: "떠 있는 창의 그림자", kind: "shadow", hint: "예: 0 6px 24px rgb(0 0 0 / 0.2)" },
  ]],
  ["차트", colors([
    ...Array.from({ length: 8 }, (_, index) => [`chart-${index + 1}`, `계열 ${index + 1}`]),
    ...Array.from({ length: 4 }, (_, index) => [`chart-tone-${index + 1}`, `한 색의 짙기 ${index + 1}`]),
  ])],
];

export const CATALOG = GROUPS.map(([title, fields]) => ({ title, fields: fields.map((field) => ({ ...field, key: `--omgr-${field.key}` })) }));
export const LABELS = Object.fromEntries(CATALOG.flatMap(({ fields }) => fields.map(({ key, label }) => [key, label])));
export const bySide = (kind) => ["color", "shadow", "colors"].includes(kind);
/** 값이 맞는지 볼 때 쓰는 CSS 속성 */
export const PROPERTIES = {
  color: "color", size: "width", ratio: "line-height", font: "font-family", shadow: "box-shadow", colors: "scrollbar-color",
};
