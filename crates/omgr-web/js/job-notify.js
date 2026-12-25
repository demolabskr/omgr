// 끝난 작업을 알리는 길. 토스트와 배지 말고 브라우저 알림과 앱의 함수로도 알린다. 길마다 한 번만 알린다.

/** 같은 목록을 쓰는 표들이 이미 알린 작업. `list` 함수로 가린다. */
const told = new WeakMap();

/** 이 화면의 다른 표가 먼저 알렸으면 거짓이다. */
export function firstToTell(list, { jobId, attempt, state }) {
  if (typeof list !== "function") return true;
  if (!told.has(list)) told.set(list, new Set());
  const seen = told.get(list);
  const name = JSON.stringify([jobId, attempt, state]);
  if (seen.has(name)) return false;
  seen.add(name);
  return true;
}

/** 브라우저 알림을 쓸 수 있는지: `granted`, `default`(물을 수 있음), `denied`나 `none`(없음) */
export function browserNotice() {
  const { isSecureContext, Notification: Api } = globalThis;
  return isSecureContext && Api ? Api.permission : "none";
}

/** 사용자가 단추를 눌렀을 때만 묻는다. */
export async function askBrowserNotice() {
  try {
    return await globalThis.Notification.requestPermission();
  } catch {
    return browserNotice();
  }
}

/** 화면을 보고 있으면 토스트로 충분하다. 토스트를 껐거나 화면이 가려져 있을 때만 띄운다. */
export function showBrowserNotice({ jobId, title, text, toast, open }) {
  if (browserNotice() !== "granted" || (toast && !document.hidden)) return;
  try {
    // 같은 `tag`는 겹치지 않고 바뀐다. 창을 여럿 띄워도 하나만 보인다.
    const notice = new globalThis.Notification(title, { body: text, tag: `omgr:${jobId}` });
    notice.onclick = () => {
      window.focus();
      notice.close();
      open();
    };
  } catch {
    // 휴대 기기의 브라우저는 서비스 워커에서만 띄울 수 있다.
  }
}
