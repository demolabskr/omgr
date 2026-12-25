// 묶는 기준 하나를 바꾸는 메뉴. 행 묶기와 피벗의 축이 함께 쓴다.

import { h } from "./dom.js";
import { openDialog } from "./dialog.js";
import { UNITS } from "./options-group.js";

/** 순서, 날짜 단위와 숫자 구간의 항목. 고르면 `change({ 바꾼 것 })`을 부른다. */
export function byItems(by, view, { change }) {
  const { t } = view;
  const { type } = view.columnsByKey.get(by.key);
  const { steps } = by;
  const pick = (label, patch, checked) => ({ label, checked, run: () => change(patch) });
  return [
    pick(t("groupAscending"), { direction: "asc" }, by.direction === "asc"),
    pick(t("groupDescending"), { direction: "desc" }, by.direction === "desc"),
    type === "date" && { label: t("groupUnitMenu"), items: UNITS.map((unit) => pick(t(`groupUnit.${unit}`), { unit }, unit === by.unit)) },
    type === "number" && { label: t("groupStepMenu"), items: [
      pick(t("groupValues"), { steps: null }, steps === null),
      pick(t("groupAuto"), { steps: { parts: 5 } }, steps?.parts !== undefined),
      pick(t("groupPercentileMenu", { count: 4 }), { steps: { percentile: 4 } }, steps?.percentile === 4),
      pick(t("groupPercentileMenu", { count: 10 }), { steps: { percentile: 10 } }, steps?.percentile === 10),
      { label: t("groupOwn"), checked: Boolean(steps?.size || steps?.edges), run: () => askSteps(by, view, change) },
    ] },
  ].filter(Boolean);
}

/** 간격이나 나누는 값을 묻는다. */
function askSteps({ key, steps }, view, change) {
  const { t } = view;
  const { title } = view.columnsByKey.get(key);
  const kind = (name, checked) => h("input", { type: "radio", name: "omgr-group-steps", value: name, ...(checked ? { checked: "" } : {}), on: { change: () => show() } });
  const [size, edges] = [kind("size", !steps?.edges), kind("edges", Boolean(steps?.edges))];
  const input = h("input", { className: "omgr-input", type: "text", inputmode: "decimal", autocomplete: "off" });
  const hint = h("p", { className: "omgr-group-hint" });
  const problem = h("p", { className: "omgr-tree-failed", role: "alert" });
  const values = { size: steps?.size ? String(steps.size) : "", edges: steps?.edges?.join(", ") ?? "" };
  let shown = null;
  const show = () => {
    if (shown) values[shown] = input.value;
    shown = edges.checked ? "edges" : "size";
    input.value = values[shown];
    input.setAttribute("aria-label", t(edges.checked ? "groupStepEdges" : "groupStepSize"));
    hint.textContent = edges.checked ? t("groupStepEdgesHint") : "";
    problem.textContent = "";
  };
  const form = h("form", { className: "omgr-group-steps", on: { submit: (event) => {
    event.preventDefault();
    const list = input.value.split(",").map((part) => (part.trim() === "" ? NaN : Number(part.trim())));
    const fits = list.every((value, place) => Number.isFinite(value) && (place === 0 || list[place - 1] < value));
    const wrong = edges.checked ? !fits : list.length !== 1 || !(list[0] > 0) || !Number.isFinite(list[0]);
    if (wrong) {
      problem.textContent = t(edges.checked ? "groupStepEdgesWrong" : "groupStepSizeWrong");
      input.focus();
      return;
    }
    const next = edges.checked ? { edges: list } : { size: list[0], from: 0 };
    close();
    change({ steps: next });
  } } },
  h("div", { className: "omgr-group-choice", role: "radiogroup" }, h("label", {}, size, ` ${t("groupStepSize")}`), h("label", {}, edges, ` ${t("groupStepEdges")}`)),
  input, hint, problem, h("div", { className: "omgr-reason-actions" }, h("button", { type: "submit", className: "omgr-button omgr-primary", text: t("groupStepApply") })));
  const { close } = openDialog(view, { label: t("groupStepTitle", { name: title }), content: form, closed: () => {} });
  show();
  input.focus();
}
