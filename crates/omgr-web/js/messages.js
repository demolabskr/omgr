// 화면 문구. 두 언어의 키는 같아야 한다. {이름}은 값으로 바뀐다.

import { OmgrError } from "./core.js";
import { CELL_MESSAGES } from "./messages-cells.js";
import { ACCESS_MESSAGES } from "./messages-access.js";
import { COMMAND_MESSAGES } from "./messages-commands.js";
import { COMPARE_MESSAGES } from "./messages-compare.js";
import { CONDITION_MESSAGES } from "./messages-conditions.js";
import { EDIT_MESSAGES } from "./messages-editing.js";
import { FILE_MESSAGES } from "./messages-files.js";
import { JOB_MESSAGES } from "./messages-jobs.js";
import { FORMAT_MESSAGES } from "./messages-formats.js";
import { FORMULA_MESSAGES } from "./messages-formulas.js";
import { GROUP_MESSAGES } from "./messages-group.js";
import { PANE_MESSAGES } from "./messages-panes.js";
import { PIVOT_MESSAGES } from "./messages-pivot.js";
import { PRINT_MESSAGES } from "./messages-print.js";
import { TREE_MESSAGES } from "./messages-tree.js";
import { VIEW_MESSAGES } from "./messages-views.js";

export const MESSAGES = {
  ko: {
    label: "목록",
    searchLabel: "검색어",
    searchArea: "{label} 검색",
    search: "검색",
    reset: "초기화",
    filterAll: "전체",
    filterChoose: "선택하세요",
    searchPlaceholder: "검색어 입력",
    conditionOpen: "상세 조건",
    recentTitle: "최근 검색어",
    recentClear: "최근 검색어 지우기",
    resetConditions: "조건 초기화",
    fillRequired: "조건 고르기",
    total: "총 {total}건",
    totalRange: "총 {total}건 중 {from}–{to}건",
    loadedSoFar: "{count}건까지 불러옴",
    selected: "{count}건 선택",
    selectedAll: "검색 결과 {count}건 선택",
    selectAll: "검색 결과 {count}건 모두 선택",
    clearSelection: "선택 해제",
    cellsSelected: "셀 {count}개",
    sortHint: "Shift를 누른 채 누르면 정렬을 더합니다.",
    sortOrder: "정렬 순서 {order}",
    expandRow: "행 펼치기",
    collapseRow: "행 접기",
    expandFailed: "내용을 불러오지 못했습니다. 접었다가 다시 펼쳐 주세요.",
    expandUnsaved: "펼친 표에 저장하지 않은 변경이 있습니다. 저장하거나 취소한 뒤 접어 주세요.",
    pageSize: "표시 개수",
    pageSizeOption: "{count}건",
    selectPage: "이 페이지 모두 선택",
    selectRow: "{row}번째 행 선택",
    pager: "{label} 페이지 이동",
    pageFirst: "처음",
    pagePrevious: "이전",
    pageNext: "다음",
    pageLast: "마지막",
    pageNumber: "{page}쪽",
    pagePreviousBlock: "앞 {count}쪽 묶음",
    pageNextBlock: "다음 {count}쪽 묶음",
    pageInput: "이동할 쪽 번호",
    pageOf: "/ {last}쪽",
    pageRange: "1부터 {last} 사이의 쪽 번호를 입력해 주세요.",
    retry: "다시 시도",
    copyLimited: "이 목록은 복사할 수 없습니다.",
    detailFailed: "상세 화면을 열지 못했습니다.",
    detailLimited: "이 행의 상세는 열 수 없습니다.",

    "status.loading": "불러오는 중입니다.",
    "status.empty": "아직 등록된 자료가 없습니다.",
    "status.noMatch": "조건에 맞는 결과가 없습니다.",
    "status.denied": "이 목록을 볼 권한이 없습니다.",
    "status.sessionExpired": "로그인이 만료됐습니다. 다시 로그인한 뒤 열어 주세요.",
    "status.noMatch.text": "검색어나 조건을 바꿔 보세요.",
    "status.denied.text": "필요하면 관리자에게 권한을 요청해 주세요.",
    "status.serverError": "목록을 불러오지 못했습니다.",
    "status.serverError.text": "잠시 후 다시 시도해 주세요. 계속되면 관리자에게 알려 주세요.",
    "status.offline": "서버에 연결하지 못했습니다.",
    "status.offline.text": "인터넷 연결을 확인해 주세요. 다시 연결되면 자동으로 불러옵니다.",
    "status.needsParent": "위 목록에서 하나를 고르면 내용이 보입니다.",
    "status.needsInput": "먼저 조건을 골라 주세요.",
    "status.needsInput.text": "표시(*)가 있는 조건을 고르면 목록을 조회합니다.",
    "status.responseInvalid": "서버 응답을 읽을 수 없어 목록을 표시하지 못했습니다.",
    "status.invalidQuery": "조회 조건이 잘못됐습니다. 검색어, 필터나 정렬을 바꿔 주세요.",
    "status.invalidKeys": "행을 구분하는 키가 없거나 겹칩니다. 선택, 상세 열기와 내보내기를 쓸 수 없습니다.",

    "notice.SELECTION_CLEARED": "조건이 바뀌어 선택을 해제했습니다.",
    "notice.SELECTION_UNVERIFIED": "이전 선택을 확인할 수 없어 해제했습니다. 다시 선택해 주세요.",

    exportTitle: "엑셀 내보내기",
    exportOpen: "엑셀 내보내기",
    exportClose: "닫기",
    exportScope: "범위",
    exportAll: "검색 결과 전체 {count}건",
    exportAllOpen: "검색 결과 전체",
    exportSelected: "선택한 {count}건",
    exportColumns: "출력 열",
    exportCheck: "대상 확인",
    exportStart: "파일 만들기",
    exportDownload: "받기",
    exportAgain: "새로 내보내기",
    exportProgress: "파일 생성 진행률",
    exportOutdated: "지금 목록과 다릅니다. 이전 조회 결과로 만든 파일입니다.",
    "export.checking": "내보낼 대상을 확인하고 있습니다.",
    "export.confirming": "{count}건을 파일로 만듭니다.",
    "export.countDiffers": "화면에서 예상한 {expected}건과 다릅니다. 내보낼 수 있는 대상은 {count}건입니다.",
    "export.requires": "파일을 만들려면 사유나 승인이 필요합니다.",
    "export.approving": "승인 절차를 진행하고 있습니다.",
    "export.starting": "파일 생성을 요청하고 있습니다.",
    "export.waiting": "파일을 만들고 있습니다.",
    "export.ready": "파일이 준비됐습니다.",
    "export.downloading": "파일을 받고 있습니다.",
    "export.done": "파일을 받았습니다.",
    "retry.prepare": "대상 다시 확인",
    "retry.start": "요청 다시 시도",
    "retry.status": "상태 확인 다시 시도",
    "retry.download": "받기 다시 시도",
    "retry.regenerate": "파일 다시 만들기",

    stateAdjusted: "저장해 둔 화면에서 지금 쓸 수 없는 정렬이나 표시 개수는 처음 값으로 열었습니다.",
    selectedNone: "선택한 행이 없습니다",
    "error.UNKNOWN": "요청을 처리하지 못했습니다.",
    "error.ENGINE_FAILED": "표의 엔진을 실행하지 못했습니다. 페이지의 보안 정책(CSP)이 WebAssembly를 막는지 확인해 주세요.",
    "error.NETWORK_ERROR": "서버와 통신하지 못했습니다.",
    "error.ACCESS_DENIED": "권한이 없습니다.",
    "error.SESSION_EXPIRED": "로그인이 만료됐습니다.",
    "error.QUERY_INVALID": "조회 조건이 잘못됐습니다.",
    "error.ROW_KEY_INVALID": "행을 구분하는 키가 올바르지 않습니다.",
    "error.RESPONSE_INVALID": "서버 응답을 읽을 수 없습니다.",
    "error.SOURCE_NOT_FOUND": "이 브라우저에 저장된 자료가 없습니다.",
    "error.EXPORT_NO_ROWS": "내보낼 행이 없습니다. 범위를 확인해 주세요.",
    "error.EXPORT_NO_COLUMNS": "출력할 열을 하나 이상 선택해 주세요.",
    "error.EXPORT_DENIED": "이 자료를 내보낼 권한이 없습니다.",
    "error.EXPORT_SCOPE_CHANGED": "확인한 뒤 대상이 바뀌었습니다. 대상을 다시 확인해 주세요.",
    "error.EXPORT_CONFIRMATION_EXPIRED": "확인한 지 오래됐습니다. 대상을 다시 확인해 주세요.",
    "error.EXPORT_REQUEST_CONFLICT": "앞선 요청과 내용이 다릅니다. 대상을 다시 확인해 주세요.",
    "error.EXPORT_GENERATION_FAILED": "파일을 만들지 못했습니다.",
    "error.EXPORT_JOB_NOT_FOUND": "파일 작업을 찾을 수 없습니다. 대상을 다시 확인해 새로 만들어 주세요.",
    "error.EXPORT_FILE_EXPIRED": "파일을 받을 수 있는 기간이 지났습니다. 대상을 다시 확인해 새로 만들어 주세요.",
    "error.EXPORT_APPROVAL_REQUIRED": "필요한 승인 절차를 통과하지 않아 파일을 만들 수 없습니다.",
    "error.FEATURE_NOT_CONNECTED": "연결하지 않은 기능입니다.",
    "error.OPTION_INVALID": "표 설정이 잘못됐습니다.",
    "error.SERVER_ERROR": "서버에서 문제가 생겼습니다.",
    "error.REQUIRED_INPUT": "꼭 필요한 조건을 먼저 골라 주세요.",
    "error.HANDLER_FAILED": "화면 처리 중 문제가 생겨 실행하지 않았습니다.",

    settings: "표 설정",
    settingsClose: "설정 닫기",
    settingsColumns: "열",
    settingsDensity: "행 높이",
    settingsTheme: "화면 색",
    settingsFormats: "조건부 서식",
    settingsReset: "처음 설정으로",
    settingsScopePage: "이 쪽 기준",
    settingsScopeAll: "검색 결과 전체 기준",
    columnsFit: "내용에 맞추기",
    columnsShowAll: "모두 보이기",
    columnWidth: "{title} 너비(px)",
    columnUp: "{title} 앞으로",
    columnDown: "{title} 뒤로",
    groupCollapse: "{title} 접기",
    groupExpand: "{title} 펼치기",
    rowHeight: "직접 지정({min}~{max}px)",
    "density.extraCompact": "아주 좁게",
    "density.compact": "좁게",
    "density.standard": "보통",
    "density.comfortable": "넓게",
    "density.large": "아주 넓게",
    "theme.omgr-light": "밝게",
    "theme.omgr-dark": "어둡게",
    "theme.minimal": "간결하게",
    "theme.minimal-dark": "간결하게(어둡게)",
    "theme.enterprise": "업무용",
    "theme.enterprise-dark": "업무용(어둡게)",
    "theme.spreadsheet": "스프레드시트",
    "theme.spreadsheet-dark": "스프레드시트(어둡게)",
    "theme.modern": "여유 있게",
    "theme.modern-dark": "여유 있게(어둡게)",
    "theme.unstyled": "꾸밈 없음",
    "theme.system": "기기 설정에 맞춤",
    "theme.inherit": "주변 화면에 맞춤",

    selectEvery: "검색 결과 모두 선택",
    selectPinned: "고정한 행 선택",
    rangeUnloaded: "아직 불러오지 않은 행이 섞여 있습니다. 그 사이를 스크롤해 불러온 뒤 다시 골라 주세요.",
    copyUnloaded: "아직 불러오지 않은 행이 섞여 있어 복사하지 않았습니다. 엑셀로 내려받거나 범위를 줄여 주세요.",
    copyTooMany: "한 번에 {limit}칸까지 복사할 수 있습니다. 더 많으면 엑셀로 내려받아 주세요.",
    blockFailed: "이 부분을 불러오지 못했습니다.",
    settingsPins: "고정",
    pinned: "고정됨",
    pinPicked: "선택한 {count}행 고정",
    unpinPicked: "선택한 {count}행 고정 해제",
    unpinRow: "행 고정 해제",
    unpinColumn: "{title} 고정 해제",
    pinSide: "{title} 고정 위치",
    "pin.none": "고정 안 함",
    "pin.left": "왼쪽 고정",
    "pin.right": "오른쪽 고정",
    pinFreeze: "현재 셀까지 고정",
    pinNone: "모두 해제",
    pinCollapse: "고정 접기",
    pinsCollapsed: "고정을 접어 두었습니다.",
    pinsExpand: "펼치기",
    pinsReleased: "고정할 자리가 모자라 {count}개를 잠시 풀었습니다.",
    pinLimit: "더 고정하면 나머지 내용이 보이지 않습니다. 다른 고정을 먼저 풀어 주세요.",
    pinNeedsCell: "기준이 될 셀을 먼저 눌러 주세요.",

    ...CONDITION_MESSAGES.ko,
    ...ACCESS_MESSAGES.ko,
    ...COMMAND_MESSAGES.ko,
    ...CELL_MESSAGES.ko,
    ...FORMAT_MESSAGES.ko,
    ...FORMULA_MESSAGES.ko,
    ...VIEW_MESSAGES.ko,
    ...EDIT_MESSAGES.ko,
    ...FILE_MESSAGES.ko,
    ...JOB_MESSAGES.ko,
    ...PRINT_MESSAGES.ko,
    ...TREE_MESSAGES.ko,
    ...GROUP_MESSAGES.ko,
    ...PANE_MESSAGES.ko,
    ...COMPARE_MESSAGES.ko,
    ...PIVOT_MESSAGES.ko,
  },
  en: {
    label: "List",
    searchLabel: "Search text",
    searchArea: "Search {label}",
    search: "Search",
    reset: "Reset",
    filterAll: "All",
    filterChoose: "Choose",
    searchPlaceholder: "Search",
    conditionOpen: "Conditions",
    recentTitle: "Recent searches",
    recentClear: "Clear recent searches",
    resetConditions: "Reset conditions",
    fillRequired: "Choose conditions",
    total: "{total} total",
    totalRange: "{from}–{to} of {total}",
    loadedSoFar: "{count} loaded so far",
    selected: "{count} selected",
    selectedAll: "All {count} results selected",
    selectAll: "Select all {count} results",
    clearSelection: "Clear selection",
    cellsSelected: "{count} cells",
    sortHint: "Hold Shift to add another sort.",
    sortOrder: "Sort order {order}",
    expandRow: "Expand row",
    collapseRow: "Collapse row",
    expandFailed: "The content could not be loaded. Collapse the row and try again.",
    expandUnsaved: "The table inside this row has unsaved changes. Save or discard them before collapsing.",
    pageSize: "Rows per page",
    pageSizeOption: "{count}",
    selectPage: "Select all on this page",
    selectRow: "Select row {row}",
    pager: "{label} pages",
    pageFirst: "First",
    pagePrevious: "Previous",
    pageNext: "Next",
    pageLast: "Last",
    pageNumber: "Page {page}",
    pagePreviousBlock: "Previous {count} pages",
    pageNextBlock: "Next {count} pages",
    pageInput: "Page number to open",
    pageOf: "of {last}",
    pageRange: "Enter a page number from 1 to {last}.",
    retry: "Try again",
    copyLimited: "Copying is not allowed for this list.",
    detailFailed: "The details could not be opened.",
    detailLimited: "The details of this row are not available.",

    "status.loading": "Loading.",
    "status.empty": "There is nothing here yet.",
    "status.noMatch": "No results match.",
    "status.denied": "You do not have permission to view this list.",
    "status.sessionExpired": "Your session has expired. Sign in again to continue.",
    "status.noMatch.text": "Try a different search or condition.",
    "status.denied.text": "Ask an administrator if you need access.",
    "status.serverError": "The list could not be loaded.",
    "status.serverError.text": "Try again in a moment. Contact an administrator if this continues.",
    "status.offline": "The server could not be reached.",
    "status.offline.text": "Check your connection. The list reloads when you are back online.",
    "status.needsParent": "Choose an item in the parent list to see its rows.",
    "status.needsInput": "Choose the required conditions first.",
    "status.needsInput.text": "The list loads once every condition marked with * is set.",
    "status.responseInvalid": "The server response could not be read, so the list is not shown.",
    "status.invalidQuery": "The query is not valid. Change the search, filter or sort order.",
    "status.invalidKeys": "Row keys are missing or duplicated. Selection, details and export are unavailable.",

    "notice.SELECTION_CLEARED": "The selection was cleared because the query changed.",
    "notice.SELECTION_UNVERIFIED": "The previous selection could not be verified and was cleared. Select the rows again.",

    exportTitle: "Export to Excel",
    exportOpen: "Export to Excel",
    exportClose: "Close",
    exportScope: "Rows",
    exportAll: "All results ({count})",
    exportAllOpen: "All results",
    exportSelected: "Selected rows ({count})",
    exportColumns: "Columns",
    exportCheck: "Check rows",
    exportStart: "Create file",
    exportDownload: "Download",
    exportAgain: "New export",
    exportProgress: "File progress",
    exportOutdated: "The list has changed. This file was made from the previous results.",
    "export.checking": "Checking the rows to export.",
    "export.confirming": "The file will contain {count} rows.",
    "export.countDiffers": "This differs from the expected {expected}. {count} rows can be exported.",
    "export.requires": "A reason or approval is required to create this file.",
    "export.approving": "Waiting for approval.",
    "export.starting": "Requesting the file.",
    "export.waiting": "Creating the file.",
    "export.ready": "The file is ready.",
    "export.downloading": "Downloading the file.",
    "export.done": "The file was downloaded.",
    "retry.prepare": "Check rows again",
    "retry.start": "Request again",
    "retry.status": "Check status again",
    "retry.download": "Download again",
    "retry.regenerate": "Create file again",

    "error.UNKNOWN": "The request could not be completed.",
    stateAdjusted: "Some saved sorting or page size can no longer be used, so the defaults were applied.",
    selectedNone: "No rows selected",
    "error.ENGINE_FAILED": "The grid engine could not start. Check whether the page's Content Security Policy blocks WebAssembly.",
    "error.NETWORK_ERROR": "The server could not be reached.",
    "error.ACCESS_DENIED": "You do not have permission.",
    "error.SESSION_EXPIRED": "Your session has expired.",
    "error.QUERY_INVALID": "The query is not valid.",
    "error.ROW_KEY_INVALID": "The row keys are not valid.",
    "error.RESPONSE_INVALID": "The server response could not be read.",
    "error.SOURCE_NOT_FOUND": "There is no saved data in this browser.",
    "error.EXPORT_NO_ROWS": "There are no rows to export. Check the row choice.",
    "error.EXPORT_NO_COLUMNS": "Select at least one column.",
    "error.EXPORT_DENIED": "You do not have permission to export this data.",
    "error.EXPORT_SCOPE_CHANGED": "The rows changed after they were checked. Check them again.",
    "error.EXPORT_CONFIRMATION_EXPIRED": "The check has expired. Check the rows again.",
    "error.EXPORT_REQUEST_CONFLICT": "This differs from the earlier request. Check the rows again.",
    "error.EXPORT_GENERATION_FAILED": "The file could not be created.",
    "error.EXPORT_JOB_NOT_FOUND": "The export was not found. Check the rows again to create a new file.",
    "error.EXPORT_FILE_EXPIRED": "The file has expired. Check the rows again to create a new file.",
    "error.EXPORT_APPROVAL_REQUIRED": "The file cannot be created without the required approval.",
    "error.FEATURE_NOT_CONNECTED": "This feature is not connected.",
    "error.OPTION_INVALID": "The table is not configured correctly.",
    "error.SERVER_ERROR": "Something went wrong on the server.",
    "error.REQUIRED_INPUT": "Choose the required conditions first.",
    "error.HANDLER_FAILED": "The action was stopped because of a problem on this page.",

    settings: "Table settings",
    settingsClose: "Close settings",
    settingsColumns: "Columns",
    settingsDensity: "Row height",
    settingsTheme: "Color theme",
    settingsFormats: "Conditional formatting",
    settingsReset: "Restore defaults",
    settingsScopePage: "based on this page",
    settingsScopeAll: "based on all results",
    columnsFit: "Fit to content",
    columnsShowAll: "Show all",
    columnWidth: "{title} width (px)",
    columnUp: "Move {title} earlier",
    columnDown: "Move {title} later",
    groupCollapse: "Collapse {title}",
    groupExpand: "Expand {title}",
    rowHeight: "Custom ({min}–{max}px)",
    "density.extraCompact": "Extra compact",
    "density.compact": "Compact",
    "density.standard": "Standard",
    "density.comfortable": "Comfortable",
    "density.large": "Large",
    "theme.omgr-light": "Light",
    "theme.omgr-dark": "Dark",
    "theme.minimal": "Minimal",
    "theme.minimal-dark": "Minimal dark",
    "theme.enterprise": "Enterprise",
    "theme.enterprise-dark": "Enterprise dark",
    "theme.spreadsheet": "Spreadsheet",
    "theme.spreadsheet-dark": "Spreadsheet dark",
    "theme.modern": "Modern",
    "theme.modern-dark": "Modern dark",
    "theme.unstyled": "Unstyled",
    "theme.system": "Match device",
    "theme.inherit": "Match page",

    selectEvery: "Select all results",
    selectPinned: "Select pinned row",
    rangeUnloaded: "Some rows in between are not loaded yet. Scroll through them and select again.",
    copyUnloaded: "Nothing was copied because some rows are not loaded yet. Export to Excel or select fewer rows.",
    copyTooMany: "You can copy up to {limit} cells at once. Export to Excel for more.",
    blockFailed: "This part could not be loaded.",
    settingsPins: "Pinning",
    pinned: "Pinned",
    pinPicked: "Pin {count} selected",
    unpinPicked: "Unpin {count} selected",
    unpinRow: "Unpin row",
    unpinColumn: "Unpin {title}",
    pinSide: "Pin {title}",
    "pin.none": "Not pinned",
    "pin.left": "Pin left",
    "pin.right": "Pin right",
    pinFreeze: "Pin up to current cell",
    pinNone: "Unpin all",
    pinCollapse: "Collapse pins",
    pinsCollapsed: "Pins are collapsed.",
    pinsExpand: "Expand",
    pinsReleased: "{count} pins were released for now to make room.",
    pinLimit: "Pinning more would hide the rest of the table. Unpin something else first.",
    pinNeedsCell: "Select a cell to pin up to first.",

    ...CONDITION_MESSAGES.en,
    ...ACCESS_MESSAGES.en,
    ...COMMAND_MESSAGES.en,
    ...CELL_MESSAGES.en,
    ...FORMAT_MESSAGES.en,
    ...FORMULA_MESSAGES.en,
    ...VIEW_MESSAGES.en,
    ...EDIT_MESSAGES.en,
    ...FILE_MESSAGES.en,
    ...JOB_MESSAGES.en,
    ...PRINT_MESSAGES.en,
    ...TREE_MESSAGES.en,
    ...GROUP_MESSAGES.en,
    ...PANE_MESSAGES.en,
    ...COMPARE_MESSAGES.en,
    ...PIVOT_MESSAGES.en,
  },
};

/** 등록한 언어팩. 기본 언어는 `MESSAGES`에 있다. */
const packs = new Map();

const isRegistered = (locale) => Object.hasOwn(MESSAGES, locale) || packs.has(locale);

function isTag(locale) {
  try {
    return typeof locale === "string" && Intl.getCanonicalLocales(locale).length === 1;
  } catch {
    return false;
  }
}

/** `zh-Hant-TW`를 `zh-Hant-TW`, `zh-Hant`, `zh`로 줄여 가며 문구가 있는 언어에서 멈춘다. */
function narrowed(locale) {
  const names = [];
  for (let at = locale; at !== ""; at = at.slice(0, Math.max(at.lastIndexOf("-"), 0))) {
    names.push(at);
    if (isRegistered(at)) return { names, found: at };
  }
  return { names, found: null };
}

/** 문구가 있는 언어인지. `en-US`처럼 지역이 붙었으면 지역을 뺀 언어로도 찾는다. */
export const hasLocale = (locale) => typeof locale === "string" && (isRegistered(locale) || (isTag(locale) && narrowed(locale).found !== null));

/** 그 언어, 지역을 뺀 언어와 부모들. 끝은 언제나 한국어다. */
export function localeChain(locale) {
  const { names: chain, found } = narrowed(locale);
  // 언어팩의 부모는 등록할 때 확인했으므로 줄이지 않는다.
  for (let at = packs.get(found)?.extends; at !== undefined; at = packs.get(at)?.extends) chain.push(at);
  if (chain.at(-1) !== "ko") chain.push("ko");
  return chain;
}

/** 그 언어의 문구 전체. 없는 문구는 부모, 한국어 순으로 채운다. */
export function messagesOf(locale) {
  return Object.assign({}, ...localeChain(locale).reverse().map((name) => packs.get(name)?.messages ?? (Object.hasOwn(MESSAGES, name) ? MESSAGES[name] : {})));
}

/**
 * 지금 판이 쓰는 문구만 고른다. 판이 바뀌며 없어진 키 때문에 표가 멈추지 않게 모르는 키는 건너뛴다.
 * 글자가 아닌 값이 있으면 `refuse(key)`를 부른다.
 */
export function knownMessages(messages, refuse) {
  const known = {};
  for (const [key, text] of Object.entries(messages)) {
    if (typeof text !== "string") refuse(key);
    if (Object.hasOwn(MESSAGES.ko, key)) known[key] = text;
  }
  return known;
}

/** `extends`를 생략하면 한국어를 잇는다. 기본 언어는 다시 등록할 수 없고 거절하면 앞선 등록이 남는다. */
export function registerLocale(locale, definition) {
  const check = (condition, path) => {
    if (!condition) throw new OmgrError("OPTION_INVALID", path);
  };
  const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  // 언어 태그가 아니면 숫자와 날짜를 표시할 수 없다.
  check(isTag(locale) && !Object.hasOwn(MESSAGES, locale), "locale.name");
  check(isObject(definition), "locale");
  for (const key of Object.keys(definition)) check(["extends", "messages", "name"].includes(key), `locale.${key}`);
  const { extends: parent = "ko", messages = {}, name = locale } = definition;
  check(typeof parent === "string" && isRegistered(parent), "locale.extends");
  for (let at = parent; packs.has(at) || at === locale; at = packs.get(at).extends) check(at !== locale, "locale.extends");
  check(typeof name === "string" && name.trim() !== "", "locale.name");
  check(isObject(messages), "locale.messages");
  const known = knownMessages(messages, (key) => check(false, `locale.messages.${key}`));
  packs.set(locale, { extends: parent, messages: known, name });
}

/** 숫자는 언어에 맞게 자릿수를 구분한다. */
export function createTranslator(messages, locale) {
  const numbers = new Intl.NumberFormat(locale);
  const translate = (key, values = {}) =>
    messages[key].replace(/\{(\w+)\}/g, (whole, name) => {
      const value = values[name];
      if (value === undefined || value === null) return whole;
      return typeof value === "number" ? numbers.format(value) : String(value);
    });
  /** 없어도 되는 문구. 없으면 빈 문자열이다. */
  translate.optional = (key) => (Object.hasOwn(messages, key) ? translate(key) : "");
  translate.error = (code) => translate(Object.hasOwn(messages, `error.${code}`) ? `error.${code}` : "error.UNKNOWN");
  return translate;
}
