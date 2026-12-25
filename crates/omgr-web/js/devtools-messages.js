// 개발 도구의 문구와 오류 코드의 설명. 표의 문구는 사용자에게, 여기의 문구는 개발자에게 하는 말이다.

import { codeOf } from "./core.js";
import { createTranslator, messagesOf } from "./messages.js";

export const LOCALES = ["ko", "en"];

const TEXTS = {
  ko: {
    title: "omgr 개발 도구", grid: "표", allGrids: "모든 표", gone: "{name} (없앰)", language: "언어", height: "개발 도구의 높이",
    collapse: "접기", expand: "펼치기", pause: "멈춤", resume: "기록 시작", clear: "지우기", save: "JSON 내려받기", saveTitle: "값, 검색어와 행 키는 들어 있지 않습니다.",
    production: "운영 모드라 호출, 이벤트와 시간을 모으지 않습니다. 상태, 플러그인과 경고는 볼 수 있습니다.",
    paused: "기록을 멈췄습니다. 멈춘 동안의 일은 남지 않습니다.",
    noGrid: "연결한 표가 없습니다.",
    "tab.log": "기록", "tab.speed": "성능", "tab.state": "상태", "tab.plugins": "플러그인", "tab.warnings": "경고", warningCount: "경고 {count}건",
    show: "보기", "show.all": "모두", "show.call": "API 호출", "show.event": "이벤트", "show.query": "조회", "show.failed": "실패와 막음",
    newEntries: "새 기록 {count}건 보기", noEntries: "아직 기록이 없습니다. 표를 조작하면 여기에 차례로 나타납니다.", noMatch: "고른 종류의 기록이 없습니다.",
    time: "시각(초)", kind: "종류", what: "내용", took: "걸린 시간", result: "결과",
    "kind.call": "API", "kind.event": "이벤트", "kind.query": "조회", "kind.draw": "렌더링",
    "outcome.running": "진행 중", "outcome.done": "마침", "outcome.failed": "실패", "outcome.sent": "알림", "outcome.allowed": "허용", "outcome.blocked": "막음", "outcome.replaced": "새 동작에 밀림", "outcome.aborted": "취소됨",
    handlers: "처리기 {count}개", noHandlers: "처리기 없음", waited: "답을 기다림", times: "{count}번", rowsOf: "{total}건 중 {rows}행", rowsOnly: "{rows}행",
    "arg.text": "글자 {count}자", "arg.list": "목록 {count}개", "arg.object": "객체 {count}개 항목", "arg.number": "수", "arg.flag": "참거짓", "arg.function": "함수", "arg.null": "null", "arg.none": "없음",
    "arg.column": "열 {name}", "arg.columns": "열 {name}", "arg.command": "명령 {name}", "arg.plugin": "플러그인 {name}", "arg.unnamed": "그 밖 {count}개",
    "speed.query": "조회", "speed.full": "렌더링(전체)", "speed.scroll": "렌더링(스크롤)", "speed.event": "이벤트 처리기",
    speedKind: "종류", count: "횟수", last: "최근", median: "중앙값", high: "95%", most: "최댓값", rows: "행", recent: "최근 조회와 렌더링",
    speedNote: "멈추거나 지우기 전까지의 최근 기록으로 셉니다. 렌더링은 표가 화면을 고치는 데 쓴 시간이고 브라우저가 칠하는 시간은 들어 있지 않습니다.", noSpeed: "아직 잰 것이 없습니다.",
    memory: "메모리", "memory.page": "페이지의 JavaScript", "memory.core": "omgr 핵심(WebAssembly)", "memory.none": "이 브라우저에서는 잴 수 없음", "memory.both": "이 페이지의 표가 함께 씁니다.",
    "state.status": "상태", "state.error": "오류", "state.source": "자료", "state.paging": "쪽 나누기", "state.page": "쪽", "state.total": "전체 건수", "state.selected": "고른 행", "state.search": "검색어", "state.filters": "필터", "state.conditions": "상세 조건", "state.sort": "정렬",
    "state.columns": "열", "state.received": "받은 행", "state.kept": "브라우저가 가진 행", "state.drawn": "그려 둔 행", "state.unsaved": "저장하지 않은 행", "state.features": "켠 기능", "state.allowed": "허용한 권한", "state.refused": "막은 권한", "state.look": "모양", "state.connection": "연결", "state.version": "버전",
    "source.rows": "rows(브라우저)", "source.loadRows": "loadRows(브라우저)", "source.loadPage": "loadPage(서버)", yes: "있음", no: "없음", none: "없음", detached: "화면에서 떼어 둔 표입니다.",
    pageOf: "{page}쪽, 한 쪽에 {pageSize}행", columnsOf: "보임 {visible}, 숨김 {hidden}, 고정 {pinned}", drawnAll: "{count}행(모두 그림)", drawnPart: "{count}행(보이는 행만)", selectedAll: "{count}행(결과 전체에서)",
    "status.idle": "시작 전", "status.loading": "불러오는 중", "status.ready": "표시함", "status.empty": "자료 없음", "status.noMatch": "맞는 행 없음", "status.denied": "권한 없음", "status.failed": "조회 실패", "status.invalidQuery": "잘못된 조건", "status.needsInput": "필수 조건 기다림", "status.invalidKeys": "행 키 오류",
    "plugin.id": "이름", "plugin.version": "버전", "plugin.status": "상태", "plugin.requiredBy": "쓰는 플러그인", "plugin.uses": "옵션에서 쓰는 곳", "plugin.code": "오류 코드", noPlugins: "이 표에 플러그인이 없습니다.", usesCount: "{count}곳",
    "plugin.active": "켜짐", "plugin.disabled": "꺼짐", "plugin.failed": "실패",
    found: "고칠 것", errors: "일어난 오류", noWarnings: "찾은 문제가 없습니다.", noErrors: "기록한 오류가 없습니다.", place: "위치", at: "일어난 곳",
    "level.error": "오류", "level.warning": "경고",
    "warn.OPTION_UNKNOWN": "모르는 옵션이라 쓰지 않습니다.", "fix.OPTION_UNKNOWN": "이름과 버전을 확인해 주세요.", "fix.OPTION_UNKNOWN.near": "{near}을(를) 뜻했는지 확인해 주세요.",
    "warn.OPTION_DEPRECATED": "없어질 옵션입니다.", "fix.OPTION_DEPRECATED": "{near}(으)로 바꿔 주세요.",
    "warn.OPTION_NO_EFFECT": "지금 설정에서는 효과가 없습니다.",
    "why.enter": "Enter로 찾는 검색(searchMode: \"enter\")은 기다리지 않습니다.", "why.fill": "height: \"fill\"일 때만 씁니다.", "why.pages": "paging: \"pages\"일 때만 씁니다.", "why.height": "표의 높이를 정해야 보이는 행만 그립니다. height나 maxHeight를 주세요.",
    "why.server": "loadPage로 받는 표에서는 부르지 않습니다. 서버에서 같은 규칙으로 처리해 주세요.", "why.audit": "audit 함수가 있어야 씁니다.", "why.find": "find를 켜야 씁니다.", "why.detail": "패널에 detail 탭이 있어야 보입니다.", "why.status": "상태 표시줄을 보이는 구성(layout)에서만 씁니다.", "why.editing": "editing을 켜야 고칠 수 있습니다.",
    "warn.STYLES_MISSING": "omgr.css를 불러오지 않았습니다.", "fix.STYLES_MISSING": "페이지에 omgr.css를 넣어 주세요.",
    "warn.HEIGHT_ZERO": "표의 본문이 보일 자리가 없습니다.", "fix.HEIGHT_ZERO": "height: \"parent\"면 상위 요소에 높이를 정하고, 아니면 height를 px로 주세요.",
    "warn.ROW_KEY_DUPLICATE": "행 키가 겹치거나 빈 행이 {count}개 있어 고르기와 편집을 쓸 수 없습니다.", "fix.ROW_KEY_DUPLICATE": "rowKey를 행마다 다른 문자열이 든 속성으로 정해 주세요.",
    "warn.ROW_KEY_MISSING": "rowKey로 정한 속성이 글자가 아니거나 없는 행이 {count}개 있습니다.", "fix.ROW_KEY_MISSING": "rowKey의 이름을 확인하고 수로 된 키는 문자열로 바꿔 주세요. 정하지 않으면 key 속성을 봅니다.",
    "warn.RESULT_ID_UNSTABLE": "조건이 같은데 loadPage가 답마다 다른 resultId를 줍니다.", "fix.RESULT_ID_UNSTABLE": "자료와 조건이 같으면 같은 값을 주세요. 매번 다르면 이어 받는 목록이 처음부터 다시 조회하고 전체 선택과 내보내기 대상을 다시 확인합니다.",
    "warn.HANDLER_SLOW": "{name} 이벤트의 처리기가 화면을 {ms}ms 멈췄습니다.", "fix.HANDLER_SLOW": "오래 걸리는 일은 처리기 밖으로 미뤄 주세요.",
    "warn.ROWS_MANY": "한꺼번에 {count}행을 그렸습니다.", "fix.ROWS_MANY": "height나 maxHeight를 주면 보이는 행만 그립니다. pageSize를 줄여도 됩니다.",
  },
  en: {
    title: "omgr DevTools", grid: "Grid", allGrids: "All grids", gone: "{name} (destroyed)", language: "Language", height: "DevTools height",
    collapse: "Collapse", expand: "Expand", pause: "Pause", resume: "Start recording", clear: "Clear", save: "Download JSON", saveTitle: "Contains no cell values, search text or row keys.",
    production: "Production mode: calls, events and timings are not collected. State, plugins and warnings are still available.",
    paused: "Recording is paused. Nothing is kept while paused.",
    noGrid: "No grid is attached.",
    "tab.log": "Log", "tab.speed": "Performance", "tab.state": "State", "tab.plugins": "Plugins", "tab.warnings": "Warnings", warningCount: "{count} warnings",
    show: "Show", "show.all": "All", "show.call": "API calls", "show.event": "Events", "show.query": "Queries", "show.failed": "Failed or blocked",
    newEntries: "Show {count} new", noEntries: "Nothing recorded yet. Use the grid and entries appear here in order.", noMatch: "Nothing of this kind.",
    time: "Time (s)", kind: "Kind", what: "Entry", took: "Took", result: "Result",
    "kind.call": "API", "kind.event": "Event", "kind.query": "Query", "kind.draw": "Render",
    "outcome.running": "Running", "outcome.done": "Done", "outcome.failed": "Failed", "outcome.sent": "Sent", "outcome.allowed": "Allowed", "outcome.blocked": "Blocked", "outcome.replaced": "Superseded", "outcome.aborted": "Aborted",
    handlers: "handlers: {count}", noHandlers: "no handlers", waited: "waited for an answer", times: "×{count}", rowsOf: "{rows} rows of {total}", rowsOnly: "{rows} rows",
    "arg.text": "text, {count} chars", "arg.list": "list of {count}", "arg.object": "object, {count} fields", "arg.number": "number", "arg.flag": "boolean", "arg.function": "function", "arg.null": "null", "arg.none": "none",
    "arg.column": "column {name}", "arg.columns": "columns {name}", "arg.command": "command {name}", "arg.plugin": "plugin {name}", "arg.unnamed": "{count} other",
    "speed.query": "Queries", "speed.full": "Render (full)", "speed.scroll": "Render (scroll)", "speed.event": "Event handlers",
    speedKind: "Kind", count: "Count", last: "Last", median: "Median", high: "95%", most: "Longest", rows: "Rows", recent: "Recent queries and renders",
    speedNote: "Based on the entries still kept. Render time is what the grid spends updating the page, not the browser's painting.", noSpeed: "Nothing measured yet.",
    memory: "Memory", "memory.page": "JavaScript of this page", "memory.core": "omgr core (WebAssembly)", "memory.none": "Not measurable in this browser", "memory.both": "Shared by every grid on this page.",
    "state.status": "Status", "state.error": "Error", "state.source": "Data", "state.paging": "Paging", "state.page": "Page", "state.total": "Total rows", "state.selected": "Selected", "state.search": "Search text", "state.filters": "Filters", "state.conditions": "Conditions", "state.sort": "Sort",
    "state.columns": "Columns", "state.received": "Rows received", "state.kept": "Rows in the browser", "state.drawn": "Rows rendered", "state.unsaved": "Unsaved rows", "state.features": "Features on", "state.allowed": "Allowed", "state.refused": "Refused", "state.look": "Look", "state.connection": "Connection", "state.version": "Version",
    "source.rows": "rows (browser)", "source.loadRows": "loadRows (browser)", "source.loadPage": "loadPage (server)", yes: "Set", no: "None", none: "None", detached: "This grid is not on the page.",
    pageOf: "page {page}, {pageSize} per page", columnsOf: "{visible} shown, {hidden} hidden, {pinned} pinned", drawnAll: "{count} (all rendered)", drawnPart: "{count} (visible rows only)", selectedAll: "{count} (from all results)",
    "status.idle": "Not started", "status.loading": "Loading", "status.ready": "Ready", "status.empty": "No data", "status.noMatch": "No match", "status.denied": "No access", "status.failed": "Query failed", "status.invalidQuery": "Invalid query", "status.needsInput": "Waiting for a required filter", "status.invalidKeys": "Invalid row keys",
    "plugin.id": "Name", "plugin.version": "Version", "plugin.status": "Status", "plugin.requiredBy": "Required by", "plugin.uses": "Used in options", "plugin.code": "Error code", noPlugins: "This grid has no plugins.", usesCount: "{count} places",
    "plugin.active": "Active", "plugin.disabled": "Off", "plugin.failed": "Failed",
    found: "To fix", errors: "Errors that occurred", noWarnings: "No problems found.", noErrors: "No errors recorded.", place: "Place", at: "Occurred in",
    "level.error": "Error", "level.warning": "Warning",
    "warn.OPTION_UNKNOWN": "Unknown option. It is ignored.", "fix.OPTION_UNKNOWN": "Check the name and the version.", "fix.OPTION_UNKNOWN.near": "Did you mean {near}?",
    "warn.OPTION_DEPRECATED": "This option will be removed.", "fix.OPTION_DEPRECATED": "Use {near} instead.",
    "warn.OPTION_NO_EFFECT": "It has no effect with the current options.",
    "why.enter": "Search on Enter (searchMode: \"enter\") does not wait.", "why.fill": "Only used with height: \"fill\".", "why.pages": "Only used with paging: \"pages\".", "why.height": "Only visible rows are rendered once the grid has a height. Set height or maxHeight.",
    "why.server": "Not called when loadPage supplies the rows. Apply the same rule on the server.", "why.audit": "Needs the audit function.", "why.find": "Needs find to be on.", "why.detail": "Shown only in a panel with the detail tab.", "why.status": "Used only by layouts with a status bar.", "why.editing": "Turn on editing to make cells editable.",
    "warn.STYLES_MISSING": "omgr.css is not loaded.", "fix.STYLES_MISSING": "Add omgr.css to the page.",
    "warn.HEIGHT_ZERO": "There is no room to show the rows.", "fix.HEIGHT_ZERO": "With height: \"parent\", give the parent a height. Otherwise set height in px.",
    "warn.ROW_KEY_DUPLICATE": "{count} rows have a repeated or empty key, so selecting and editing are off.", "fix.ROW_KEY_DUPLICATE": "Set rowKey to a property with a different string in every row.",
    "warn.ROW_KEY_MISSING": "In {count} rows the rowKey property is missing or not a string.", "fix.ROW_KEY_MISSING": "Check the rowKey name and turn numeric keys into strings. Without rowKey the property is \"key\".",
    "warn.RESULT_ID_UNSTABLE": "loadPage returns a new resultId every time although the query is the same.", "fix.RESULT_ID_UNSTABLE": "Return the same value while the data and the query are the same. Otherwise continuous lists reload from the start, and select-all and export checks repeat.",
    "warn.HANDLER_SLOW": "Handlers of the {name} event blocked the page for {ms} ms.", "fix.HANDLER_SLOW": "Move slow work out of the handler.",
    "warn.ROWS_MANY": "{count} rows were rendered at once.", "fix.ROWS_MANY": "Set height or maxHeight to render only visible rows, or use a smaller pageSize.",
  },
};

/** 표의 문구에 없거나, 개발자에게는 다르게 알려야 하는 코드 */
const CODES = {
  ko: {
    UNKNOWN: "코드가 없는 오류입니다. 콘솔에서 원래 오류를 확인해 주세요.",
    APP: "앱이나 서버가 정한 코드입니다. 그 코드를 만든 쪽에서 뜻을 확인해 주세요.",
    EXPORT_LIMIT: "한 번에 내보낼 수 있는 건수를 넘었습니다. exporting과 egress의 한도를 확인해 주세요.",
    CHART_IMAGE_FAILED: "차트를 그림으로 만들지 못했습니다. 차트를 다 그렸는지, 보안 정책(CSP)이 blob: 그림을 막는지 확인해 주세요.",
    FIND_INVALID: "찾기에 넣은 정규식이 맞지 않습니다.",
    FILE_TOO_MANY: "한 번에 가져올 수 있는 파일의 수를 넘었습니다.",
    OPTION_INVALID: "옵션이나 인수의 값이 맞지 않습니다. 함께 적힌 위치의 값을 확인해 주세요.",
    FEATURE_NOT_CONNECTED: "켜지 않았거나 연결 함수를 주지 않은 기능을 불렀습니다.",
    HANDLER_FAILED: "앱이 넣은 함수나 이벤트 처리기가 오류를 던졌습니다.",
    RESPONSE_INVALID: "연결 함수가 돌려준 답의 모양이 맞지 않습니다. rows, total, page, pageSize와 resultId를 확인해 주세요.",
    SAVE_TIMEOUT: "저장 함수가 정한 시간(editing.timeout) 안에 답하지 않았습니다. 서버가 저장했는지는 알 수 없습니다.",
    ENGINE_FAILED: "WebAssembly를 실행하지 못했습니다. 보안 정책(CSP)의 script-src에 'wasm-unsafe-eval'이 있는지 확인해 주세요.",
    ROW_KEY_INVALID: "행 키가 비었거나 겹칩니다. rowKey를 확인해 주세요.",
    QUERY_INVALID: "없는 열이나 받을 수 없는 값으로 조회했습니다.",
    SERVER_ERROR: "연결 함수가 코드 없는 오류를 던졌습니다. 서버의 응답을 확인해 주세요.",
    PLUGIN_CLOSED: "표를 없앤 뒤에 플러그인이나 옵션을 바꾸려 했습니다.",
    PLUGIN_CONFLICT: "함께 쓸 수 없는 플러그인이 켜져 있습니다.",
    PLUGIN_CYCLE: "플러그인이 서로를 필요로 해 켤 순서를 정할 수 없습니다.",
    PLUGIN_DUPLICATE: "이름이 같은 플러그인이 이미 있습니다.",
    PLUGIN_FAILED: "플러그인을 켜는 도중에 오류가 났습니다. 표는 그 플러그인 없이 열립니다.",
    PLUGIN_IN_USE: "다른 플러그인이나 옵션이 쓰고 있어 끌 수 없습니다.",
    PLUGIN_MISSING: "필요한 플러그인이 없거나 켜지지 않았습니다.",
    PLUGIN_VERSION: "플러그인이 지원하는 버전이 아닙니다.",
  },
  en: {
    SAVE_TIMEOUT: "The save function did not answer within editing.timeout. Whether the server stored it is unknown.",
    ENGINE_FAILED: "WebAssembly could not run. Check that script-src in the Content Security Policy has 'wasm-unsafe-eval'.",
    UNKNOWN: "An error without a code. Check the console for the original error.",
    APP: "A code defined by the app or the server. Check its meaning there.",
    EXPORT_LIMIT: "More rows than one export allows. Check the limits in exporting and egress.",
    CHART_IMAGE_FAILED: "The chart could not be turned into an image. Check that the chart is drawn and that the security policy (CSP) allows blob: images.",
    FIND_INVALID: "The regular expression for find is not valid.",
    FILE_TOO_MANY: "More files than one import allows.",
    OPTION_INVALID: "An option or argument has an invalid value. Check the value at the given place.",
    FEATURE_NOT_CONNECTED: "The feature is off or its function was not provided.",
    HANDLER_FAILED: "A function or event handler supplied by the app threw an error.",
    RESPONSE_INVALID: "The answer of a connected function has the wrong shape. Check rows, total, page, pageSize and resultId.",
    ROW_KEY_INVALID: "Row keys are empty or repeated. Check rowKey.",
    QUERY_INVALID: "The query used a missing column or a value that is not accepted.",
    SERVER_ERROR: "A connected function threw an error without a code. Check the server response.",
    PLUGIN_CLOSED: "Plugins or options were changed after the grid was destroyed.",
    PLUGIN_CONFLICT: "A plugin that cannot be used together is on.",
    PLUGIN_CYCLE: "Plugins require each other, so there is no order to start them.",
    PLUGIN_DUPLICATE: "A plugin with this name already exists.",
    PLUGIN_FAILED: "The plugin failed while starting. The grid opens without it.",
    PLUGIN_IN_USE: "Another plugin or an option uses it, so it cannot be turned off.",
    PLUGIN_MISSING: "A required plugin is missing or not on.",
    PLUGIN_VERSION: "The plugin does not support this version.",
  },
};

/** 표의 언어에서 개발 도구의 언어를 정한다. 한국어가 아니면 영어다. */
export const localeFor = (locale) => (/^ko\b/i.test(locale ?? "ko") ? "ko" : "en");

export const textsOf = (locale) => createTranslator(TEXTS[locale], locale);

/** 오류 코드의 설명. omgr가 모르는 코드는 연결 함수가 정한 것이다. */
export const codeText = (code, locale) => (Object.hasOwn(CODES[locale], code) ? CODES[locale][code] : messagesOf(locale)[`error.${code}`] ?? CODES[locale].APP);

/** 오류나 코드를 고른 언어로 설명한다. 코드는 언어와 무관하게 같다. */
export function explainError(error, locale = "ko") {
  const code = typeof error === "string" ? error : codeOf(error, "UNKNOWN");
  const language = localeFor(locale);
  return { code, path: typeof error === "string" ? null : error?.path ?? null, text: codeText(code, language) };
}

/** 점검에서 찾은 것을 고른 언어로 설명한다. 코드와 위치는 언어와 무관하게 같다. */
export function explainItem(item, locale) {
  const say = textsOf(locale);
  const { code, level, path = null, near, why } = item;
  const own = Boolean(say.optional(`warn.${code}`));
  const hint = !own ? "" : why ? say(`why.${why}`) : near && say.optional(`fix.${code}.near`) ? say(`fix.${code}.near`, { near }) : say(`fix.${code}`, item);
  return { code, level, path: item.plugin && path === null ? item.plugin : path, text: own ? say(`warn.${code}`, item) : codeText(code, locale), hint };
}

export const TEXT_KEYS = Object.fromEntries(LOCALES.map((locale) => [locale, Object.keys(TEXTS[locale])]));
