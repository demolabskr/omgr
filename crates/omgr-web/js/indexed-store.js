// 받은 행을 IndexedDB에 보관한다. 다른 저장소보다 크게 담고 화면을 멈추지 않는다.

const DATABASE = "omgr";
const TABLE = "rows";

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** `{ read, write, remove }`. 쓸 수 없는 환경이면 null이다. */
export function indexedStore() {
  if (!globalThis.indexedDB) return null;
  let opened = null;
  const open = () => {
    opened ??= (async () => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
      const database = await done(request);
      // 앱이 데이터베이스를 지우려 할 때 막지 않는다.
      database.onversionchange = () => {
        database.close();
        opened = null;
      };
      return database;
    })();
    opened.catch(() => { opened = null; });
    return opened;
  };
  /** 쓰기는 거래가 끝나야 남는다. */
  const change = async (run) => {
    const transaction = (await open()).transaction(TABLE, "readwrite");
    run(transaction.objectStore(TABLE));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
  };
  return {
    read: async (name) => (await done((await open()).transaction(TABLE, "readonly").objectStore(TABLE).get(name))) ?? null,
    write: (name, text) => change((table) => table.put(text, name)),
    // 이름은 모두 이 글자보다 앞에 온다.
    remove: (prefix) => change((table) => table.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`))),
  };
}
