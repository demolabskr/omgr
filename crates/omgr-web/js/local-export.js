// 브라우저 처리 표의 내보내기. 서버의 연결 함수와 같은 모양이라 내보내기 창은 둘을 구분하지 않는다.

import { codeOf, OmgrError, randomKey } from "./core.js";
import { FileEngine } from "./file-engine.js";
import { isAdded, writeAdded } from "./file-plugins.js";
import { checkMark, drawnMark, extraSheet, sectionTitle, sheetOf } from "./sheet-maker.js";

const MIME = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv", json: "application/json", jsonl: "application/x-ndjson",
};
/** 한 줄에 객체 하나인 JSON은 확장자가 다르다. */
const extensionOf = ({ format, options }) => (format === "json" && options.json?.shape === "lines" ? "jsonl" : format);
/** 행 수로 나누지 않을 때의 한 묶음. 엔진이 시트에 맞게 줄인다. */
const WHOLE = 1_048_574;
/** 사용자의 시간대로 적은 지금 시각. 엔진은 시계를 쓰지 않는다. */
function wallClock() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

/** 이 시간(ms) 안에 끝나면 진행 상황을 보이지 않고 바로 받는다. */
const QUICK = 400;

const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms, "late"); });

/**
 * 브라우저에서 파일을 만드는 연결 함수. 서버의 연결 함수도 있으면 많은 행은 그쪽에 맡긴다.
 * `served`는 앱이 준 함수이고 없으면 null이다.
 */
export function localExport(view, served = null) {
  /** 확인한 대상. 파일을 만들거나 다시 확인하면 바뀐다. */
  let confirmed = null;
  /** 만드는 중이거나 만든 파일 하나. 목록으로 넘기면 여기에서는 잊는다. */
  let making = null;
  let place = null;

  const publicOf = ({ jobId, status, progress, code }) => ({ jobId, status, progress, code });

  /** 파일을 하나씩 만들면서 진행률을 알린다. */
  async function make(work, sheets, { format, options, plan, extension, custom }) {
    const { label, storage, exporting } = view.options;
    const { signal } = work.controller;
    const run = (name, args) => work.engine.run(name, args, { signal, here: work.here });
    const known = { ...(await exporting.nameValues?.()), gridName: storage?.menu ?? label, title: label, userName: storage?.user ?? "", now: wallClock(), format: custom ? "json" : format, extension };
    const names = { template: exporting.fileName, values: known };
    if (custom) {
      const { bytes, type } = await custom;
      return { bytes, type, fileName: await run("name", names), zipped: false };
    }
    if (!plan) {
      const bytes = await run("write", { book: { sheets }, options: { format, ...options } });
      return { bytes, fileName: await run("name", names), zipped: false };
    }
    const { id, left } = await run("split", { book: { sheets }, options: { format, ...options }, plan });
    let done = 0;
    for (let part = await run("part", { id }); part; part = await run("part", { id })) {
      done += part.rows;
      // 하나뿐이면 끝날 때까지 얼마나 했는지 알 수 없다.
      if (left > 1) work.tell({ status: "writing", done: Math.min(done, work.job.total), progress: Math.min(done / work.job.total, 1) });
    }
    if (left > 1) work.tell({ status: "zipping", progress: null });
    return run("pack", { id, ...names });
  }

  function begin(jobId, sheets, { total, ...given }) {
    const work = {
      controller: new AbortController(), here: place === "direct", engine: place === "direct" ? view.files : new FileEngine(), file: null, error: null, listener: null,
      job: { jobId, kind: "export", title: view.options.label, status: "writing", createdAt: new Date().toISOString(), total, done: null, progress: null },
      tell(change) {
        Object.assign(work.job, change);
        work.listener?.({ ...work.job });
      },
    };
    work.finished = make(work, sheets, given).then(({ bytes, fileName, zipped, type }) => {
      work.file = { blob: new Blob([bytes], { type: type ?? (zipped ? "application/zip" : MIME[given.extension]) }), fileName };
      work.tell({ status: "done", progress: null, done: null });
    }, (error) => {
      const stopped = work.controller.signal.aborted;
      work.error = stopped ? null : error;
      work.tell({ status: stopped ? "cancelled" : "failed", progress: null, ...(stopped ? {} : { code: codeOf(error) }) });
    }).finally(() => { if (!work.here) work.engine.stop(); });
    return work;
  }

  /** 옵션을 고쳐야 하는 오류는 그대로 던져 창이 까닭을 보이게 한다. */
  const answer = (work) => {
    if (work.error) throw work.error;
    return publicOf(work.job);
  };

  return {
    /** 지금 파일을 만드는 곳. `direct`, `worker`, `server`나 `job`이고 고르기 전에는 null이다. */
    get place() {
      return place;
    },
    get atServer() {
      return place === "server" || place === "job";
    },
    async prepareExport(request, context) {
      const { query, keys, excludedKeys, columns, resultId, format, values, options, split = null, totals = false, grouped } = request;
      if (resultId !== view.source.resultId) throw new OmgrError("EXPORT_SCOPE_CHANGED");
      let rows = view.source.exportRows({ query, keys, excludedKeys });
      // 앱의 함수로 나누거나 화면처럼 묶는 일은 서버가 할 수 없다.
      const serves = served !== null && !isAdded(format) && !split?.by?.of && !grouped;
      place = JSON.parse(view.wasm.placeOf(rows.length, columns.length, true, serves, JSON.stringify(view.options.exporting.run)));
      if (serves && (place === "server" || place === "job")) {
        checkMark(view, format, { server: true });
        return served.prepareExport(request, context);
      }
      checkMark(view, format);
      if (view.settleFormulas()) rows = view.source.exportRows({ query, keys, excludedKeys });
      confirmed = { id: randomKey(), rows, columns, format, values, options, split, totals, grouped: Boolean(grouped) };
      return { confirmationId: confirmed.id, count: rows.length, columns };
    },
    async startExport(request, context) {
      const { requestKey, confirmationId } = request;
      if (this.atServer) return served.startExport(request, context);
      if (confirmed?.id !== confirmationId) throw new OmgrError("EXPORT_CONFIRMATION_EXPIRED");
      const { rows, columns, format, grouped, options, split, totals, values } = confirmed;
      const { label, exporting } = view.options;
      const { signal } = context;
      const { t } = view;
      if (isAdded(format)) {
        if (rows.length > view.egress(format).max) throw new OmgrError("EXPORT_LIMIT");
        // 확인한 뒤에 플러그인을 껐거나 창을 닫았을 수 있다.
        const extension = view.options.addedFiles.find(({ key }) => key === format)?.extension;
        if (!extension) throw new OmgrError("EXPORT_DENIED");
        checkMark(view, format);
        if (signal.aborted) throw new DOMException("cancelled", "AbortError");
        making?.controller.abort();
        const custom = Promise.resolve().then(() => writeAdded(view, format, { rows, keys: columns, values, header: options.header !== false, signal: work.controller.signal }));
        const work = begin(requestKey, [], { total: rows.length, format, extension, options, plan: null, custom });
        making = work;
        await Promise.race([work.finished, delay(QUICK)]);
        return answer(work);
      }
      const main = await sheetOf(view, { name: label, rows, keys: columns, values, format, keep: options.xlsx?.keep, totals, grouped, by: split?.by, signal });
      const sheets = [main.sheet];
      if (format === "xlsx" && exporting.sheets) for (const item of await exporting.sheets()) sheets.push(await extraSheet(item, values));
      // 시트를 나눠도 한 파일로 나가는 행은 모두 센다.
      const total = sheets.slice(1).reduce((sum, sheet) => sum + sheet.rows.length, rows.length);
      if (total > view.egress(format).max) throw new OmgrError("EXPORT_LIMIT");
      const image = await drawnMark(view, format);
      if (signal.aborted) throw new DOMException("cancelled", "AbortError");
      making?.controller.abort();
      const by = split?.by;
      const work = begin(requestKey, sheets, {
        total, format, extension: extensionOf({ format, options }),
        options: format === "xlsx" ? { ...options, xlsx: { ...options.xlsx, ...(main.rowHeight ? { rowHeight: main.rowHeight } : {}), ...(image ? { watermark: { image } } : {}) } } : options,
        plan: split && {
          rows: split.rows ?? WHOLE, into: split.into, maxBytes: split.maxBytes,
          ...(by ? { sections: main.sections, ...(totals ? { overview: { name: t("exportTotalRow"), section: sectionTitle(by, view), count: t("exportCountTitle"), total: t("exportWhole") } } : {}) } : {}),
        },
      });
      making = work;
      await Promise.race([work.finished, delay(QUICK)]);
      return answer(work);
    },
    async getExportStatus(request, context) {
      if (this.atServer) return served.getExportStatus(request, context);
      const work = making;
      if (work?.job.jobId !== request.jobId) return { jobId: request.jobId, status: "expired" };
      await Promise.race([work.finished, delay(QUICK)]);
      return answer(work);
    },
    async downloadExport(request, context) {
      if (this.atServer) return served.downloadExport(request, context);
      if (making?.job.jobId !== request.jobId || !making.file) throw new OmgrError("EXPORT_FILE_EXPIRED");
      return making.file;
    },
    /** 만들기를 멈춘다. */
    cancel() {
      making?.controller.abort();
    },
    /** 아직 받지 않은 파일을 작업 목록으로 넘긴다. 다 만들었어도 넘기며, 넘긴 작업의 상태를 돌려준다. */
    release() {
      if (!making || making.job.status === "cancelled" || !view.jobs) return null;
      const work = making;
      making = null;
      const local = {
        cancel: async () => {
          work.controller.abort();
          await work.finished;
          return { ...work.job };
        },
        download: async () => {
          if (!work.file) throw new OmgrError("EXPORT_FILE_EXPIRED");
          return work.file;
        },
        stop: () => {
          work.listener = null;
          work.controller.abort();
          work.file = null;
        },
      };
      work.listener = view.jobs.adopt({ ...work.job }, local);
      return work.job.status;
    },
    /** 창을 닫거나 권한이 바뀌면 만들던 것과 만든 파일도 버린다. */
    forget() {
      confirmed = null;
      making?.controller.abort();
      making = null;
      place = null;
    },
  };
}
