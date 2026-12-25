// 사용자의 권한을 서버에서 바꾸고 표에는 통지만 한다. 무엇을 가리고 막을지는 서버가 정한다. 모든 자료는 가상이다.
import { createGrid } from "omgr";
import { createApi } from "./api.js";
import { columnGroups, columns, filters } from "./orders.js";

const element = (id) => document.querySelector(`#${id}`);
const userSelect = element("user");
const message = element("message");
const auditRows = document.querySelector("#audit tbody");
const CHECKS = ["mask", "reveal", "proof", "block-detail", "block-amount", "block-export"];

/** 감사 기록은 어느 사용자를 고르든 관리자로 읽는다. 실제 시스템에서는 관리 화면에 따로 둔다. */
const admin = createApi("kim");
const AUDIT_SHOWN = 12;
const ACTIONS = {
  query: "조회", reveal: "원문 열람", conceal: "다시 가림", detail: "상세", copy: "복사", export: "내보내기",
  "view.save": "보기 저장", "view.remove": "보기 삭제", "view.apply": "보기 적용", command: "명령", "edit.save": "저장", "edit.discard": "변경 취소", access: "권한 확인",
};
const RESULTS = { started: "시작", done: "완료", partial: "일부", denied: "거부", failed: "실패" };

userSelect.value = new URLSearchParams(location.search).get("user") ?? userSelect.value;
if (userSelect.selectedIndex < 0) userSelect.selectedIndex = 0;

let grid = null;
/** 앞선 변경이 끝난 뒤에 다음 변경을 보낸다. 빠르게 눌러도 마지막 상태가 남는다. */
let work = Promise.resolve();
let auditTimer = 0;

/** 시험용 주소. 실제 시스템에서는 관리자가 권한을 바꾸고 서버가 화면에 통지한다. */
async function demo(path, body) {
  const response = await fetch(`/api/demo${path}`, {
    method: body ? "POST" : "GET",
    headers: body && { "content-type": "application/json" },
    body: body && JSON.stringify(body),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("DEMO_FAILED");
  return response.json();
}

/** 서버의 지금 설정을 체크박스에 옮긴다. */
async function readChecks(user) {
  const { permissions, masked, rowAccess, revealProof } = await demo(`?user=${encodeURIComponent(user)}`);
  const checked = {
    mask: masked.includes("contact"),
    reveal: permissions.reveal,
    proof: revealProof,
    "block-detail": rowAccess.some(({ deny }) => deny.includes("detail")),
    "block-amount": rowAccess.some(({ cells }) => cells.amount?.includes("copy")),
    "block-export": !permissions.export,
  };
  for (const id of CHECKS) element(id).checked = checked[id];
}

async function writeChecks(user) {
  const checked = Object.fromEntries(CHECKS.map((id) => [id, element(id).checked]));
  const deny = checked["block-detail"] ? ["detail"] : [];
  const cells = checked["block-amount"] ? { amount: ["copy"] } : {};
  const judged = checked["block-detail"] || checked["block-amount"];
  await demo("", {
    permissions: { user, masked: checked.mask ? ["contact"] : [], reveal: checked.reveal, export: !checked["block-export"] },
    rowAccess: { user, rules: judged ? [{ status: "완료", deny, cells }] : [] },
    revealProof: checked.proof,
  });
}

/** 기록이 잇달아 와도 표는 한 번만 다시 그린다. */
function refreshAudit() {
  clearTimeout(auditTimer);
  auditTimer = setTimeout(showAudit, 200);
}

async function showAudit() {
  try {
    const { entries } = await admin.loadAudit();
    auditRows.replaceChildren(...entries.slice(0, AUDIT_SHOWN).map((entry) => {
      const row = document.createElement("tr");
      const cells = [
        new Date(entry.receivedAt).toLocaleTimeString("ko"), entry.user, ACTIONS[entry.action] ?? entry.action, RESULTS[entry.result] ?? entry.result,
        entry.count ?? "", entry.origin === "server" ? "서버" : "화면", [entry.reason, entry.code].filter(Boolean).join(" · "),
      ];
      for (const text of cells) row.insertCell().textContent = String(text);
      row.lastElementChild.className = "audit-reason";
      return row;
    }));
  } catch {
    message.textContent = "감사 기록을 불러오지 못했습니다.";
  }
}

async function show(user) {
  // 이전 사용자의 행과 원문을 먼저 지운다. 화면 설정과 보관한 자료는 사용자마다 따로 두므로 표를 새로 만든다.
  grid?.revokeAccess();
  grid?.destroy();
  grid = null;
  history.replaceState(null, "", `?user=${encodeURIComponent(user)}`);
  const api = createApi(user);
  grid = await createGrid(element("orders"), {
    ...api.grid,
    label: "주문",
    rowKey: "key",
    // 서버가 이미 가려서 보낸다. 서버가 가린 열을 알리지 않아도 원문이 보이지 않게 규칙을 함께 적는다.
    columns: columns.map((column) => (column.key === "contact" ? { ...column, mask: "phone", width: 180 } : column)),
    columnGroups,
    filters,
    pageSize: 10,
    storage: { user, menu: "permissions" },
    rowClick: "none",
    detailHref: ({ key }) => `./?user=${encodeURIComponent(user)}#/orders/${encodeURIComponent(key)}`,
    // 서버의 권한을 좁힐 수만 있다. 넓히지는 못한다.
    permissions: { create: false, edit: false, delete: false, paste: false, import: false, print: false },
    // 완료된 주문은 승인할 것이 없다. 화면의 편의이며 실제 승인은 서버가 다시 확인해야 한다.
    can: ({ action, row }) => action !== "approve" || row?.status !== "완료",
    commands: {
      approve: {
        label: "승인", icon: "check",
        enabled: ({ keys }) => keys.length > 0,
        run: ({ keys }) => {
          message.textContent = `${keys.length}건을 승인한 것으로 표시했습니다(가상).`;
        },
      },
    },
    toolbar: { items: [{ align: "start", command: "approve" }, "|", "copy", { align: "end", command: "refresh" }, "settings", "export"] },
    reveal: {
      load: api.reveal,
      verify: async (request, options) => {
        const verified = await api.verifyIdentity(request, options);
        if (element("proof").checked) message.textContent = "추가 인증을 확인했습니다(가상).";
        return verified;
      },
      reason: "required",
      scope: "cell",
      seconds: 30,
    },
    audit: (entry) => {
      // 기록하지 못해도 사용자의 동작은 막지 않는다. 원문 열람은 서버가 따로 남긴다.
      api.audit(entry).then(refreshAudit, () => {});
    },
    cache: { store: "session", seconds: 600 },
  });
  window.grid = grid;
}

function enqueue(step, failure) {
  work = work.then(step).catch(() => {
    message.textContent = failure;
  });
  return work;
}

for (const id of CHECKS) {
  element(id).addEventListener("change", () => enqueue(async () => {
    const user = userSelect.value;
    message.textContent = "";
    try {
      await writeChecks(user);
    } catch (error) {
      // 바뀌지 않은 권한을 바뀐 것처럼 보이지 않는다.
      await readChecks(user);
      throw error;
    }
    // 표를 그대로 두고 권한이 바뀌었다는 것만 알린다.
    await grid?.recheckAccess();
    refreshAudit();
  }, "권한을 바꾸지 못했습니다. 다시 시도해 주세요."));
}

function open() {
  return enqueue(async () => {
    const user = userSelect.value;
    message.textContent = "";
    await readChecks(user);
    await show(user);
    refreshAudit();
  }, "표를 준비하지 못했습니다. 화면을 새로 고쳐 주세요.");
}

userSelect.addEventListener("change", open);
element("refresh-audit").addEventListener("click", showAudit);
await open();
