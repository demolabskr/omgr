// 변수 한 줄의 입력. 바꾼 값은 `commit(sides, key, value)`로만 넘기고, 화면은 `sync`가 자료에 맞춘다.
import { h } from "/dist/dom.js";
import { registerTheme } from "omgr";
import { bySide, FONTS, LABELS, PROPERTIES, SIDE_NAMES } from "./catalog.js";
import { colorOf, expand, parseColor, SIDES } from "./model.js";

const canvas = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });

/** `rgb()`가 아닌 표기도 브라우저가 칠한 색으로 읽는다. Canvas처럼 밝고 어두움에 따라 다른 색은 알 수 없는 것으로 본다. */
export function readColor(text) {
  const known = parseColor(text);
  if (known || /^canvas/i.test(text) || !CSS.supports("color", text)) return known;
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = text;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a / 255];
}

const toHex = (color) => `#${color.slice(0, 3).map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;

/** 쓸 수 없는 값이면 까닭을 돌려준다. */
function refuse(kind, key, value, values) {
  try {
    registerTheme("theme-editor-check", { variables: { [key]: value } });
  } catch {
    return "url(), 세미콜론, 중괄호와 역슬래시는 쓸 수 없습니다.";
  }
  const flat = expand(value, { ...values, [key]: value });
  if (flat === null) return "var()가 가리키는 변수를 찾을 수 없습니다.";
  const property = PROPERTIES[kind];
  if (property && !CSS.supports(property, flat)) return { color: "색으로 읽을 수 없습니다.", size: "14px처럼 단위를 붙인 길이를 넣으세요.", ratio: "1.5처럼 수를 넣으세요." }[kind] ?? "이 변수에 쓸 수 없는 값입니다.";
  if (kind === "ratio" && !/^[\d.]+$/.test(flat)) return "1.5처럼 단위 없는 수를 넣으세요.";
  if (kind === "size" && /%|^(auto|fit|min-|max-)/.test(flat)) return "14px처럼 단위를 붙인 길이를 넣으세요.";
  return null;
}

/** 수만 적으면 px로 본다. calc 안에서는 단위 없는 0도 쓸 수 없다. */
const tidy = (kind, text) => (kind === "size" && /^\d+(\.\d+)?$/.test(text) ? `${text}px` : text);

/** 한 값을 정하는 입력 묶음. `side`가 null이면 라이트와 다크를 함께 바꾼다. */
class Control {
  #field;
  #kind;
  #invalid = false;

  constructor(field, side) {
    this.#field = field;
    this.#kind = field.spec.kind;
    this.sides = side ? [side] : SIDES;
    const { spec } = field;
    const name = side ? `${spec.label} ${SIDE_NAMES[side]}` : spec.label;
    const text = { type: "text", "aria-label": `${name} 값`, "aria-describedby": field.noteId, title: "비우면 바탕 테마의 값으로 돌아갑니다.", spellcheck: "false", autocomplete: "off", on: { input: () => this.#typed(), change: () => this.#leave() } };
    if (this.#kind === "color") this.picker = h("input", { type: "color", "aria-label": `${name} 색 고르기`, on: { input: () => this.#picked() } });
    if (this.#kind === "size" || this.#kind === "ratio") {
      this.range = h("input", { type: "range", min: spec.min, max: spec.max, step: spec.step ?? 1, "aria-label": name, on: { input: () => this.#send(this.range.value + (this.#kind === "size" ? "px" : "")) } });
    }
    const options = this.#kind === "font" ? [...FONTS, ["", "직접 입력"]] : spec.options;
    if (options) this.select = h("select", { "aria-label": name, on: { change: () => (this.select.value === "" ? this.text.select() : this.#send(this.select.value)) } }, ...options.map(([value, label]) => h("option", { value, text: label })));
    if (this.#kind !== "choice") this.text = h("input", text);
    this.element = h("div", { className: `control ${this.#kind}` }, side && !bySide(this.#kind) && h("span", { className: "side", text: SIDE_NAMES[side] }), this.picker, this.range, this.select, this.text);
  }

  get first() {
    return this.text ?? this.select;
  }

  #send(value) {
    this.#invalid = false;
    this.text?.removeAttribute("aria-invalid");
    this.#field.note = "";
    this.#field.commit(this.sides, value);
  }

  #picked() {
    const alpha = this.color?.[3] ?? 1;
    const [r, g, b] = parseColor(this.picker.value);
    // 색상 선택기는 투명도를 모른다. 비치던 색은 비치는 정도를 남긴다.
    this.#send(alpha > 0 && alpha < 1 ? `rgb(${r} ${g} ${b} / ${Math.round(alpha * 100) / 100})` : this.picker.value);
  }

  #typed() {
    const value = tidy(this.#kind, this.text.value.trim());
    const why = value && refuse(this.#kind, this.#field.spec.key, value, this.values);
    if (!why) return this.#send(value || null);
    this.#invalid = true;
    this.text.setAttribute("aria-invalid", "true");
    this.#field.say(why);
  }

  /** 잘못된 글자를 두고 떠나면 앞의 값을 다시 보인다. 까닭은 다음에 고칠 때까지 남는다. */
  #leave() {
    if (this.#invalid) this.#field.say(`‘${this.text.value.trim()}’ 대신 앞의 값을 유지했습니다. ${this.#field.note}`);
    this.#invalid = false;
    this.text.removeAttribute("aria-invalid");
    this.sync(this.values, this.changed, true);
  }

  sync(values, changed, force = false) {
    const { key } = this.#field.spec;
    const raw = values[key] ?? "";
    const flat = expand(raw, values) ?? "";
    this.values = values;
    this.changed = changed;
    this.element.classList.toggle("changed", changed);
    if (this.picker) {
      this.color = colorOf(values, key, readColor);
      this.picker.value = toHex(this.color ?? [255, 255, 255]);
      this.picker.classList.toggle("clear", !this.color || this.color[3] === 0);
    }
    if (this.select) {
      const known = [...this.select.options].some((option) => option.value === raw);
      if (!known && this.#kind === "choice") this.select.append(h("option", { value: raw, text: raw === "inherit" ? "상위 화면을 따름" : raw }));
      this.select.value = known || this.#kind === "choice" ? raw : "";
    }
    if (this.range) this.range.value = this.#kind === "size" ? this.#field.toPixels(flat) : flat;
    if (!this.text || (!force && (this.#invalid || document.activeElement === this.text))) return;
    // 다른 변수를 따르는 값은 지금의 결과를 보인다. 계산식은 길이로 바꿔 보인다.
    this.text.value = flat.includes("calc(") && !changed ? `${this.#field.toPixels(flat)}px` : flat;
    this.text.placeholder = raw === "" ? "없음" : "";
  }

  /** 되돌리기나 실행 취소로 값이 바뀌면 고치던 글자보다 자료를 따른다. */
  renew() {
    this.#invalid = false;
    this.text?.removeAttribute("aria-invalid");
    this.sync(this.values, this.changed, true);
  }
}

let serial = 0;

export class Field {
  #commit;
  #note;
  #low;
  #split = false;

  /** `actions`는 { commit, toPixels } */
  constructor(spec, actions) {
    this.spec = spec;
    this.#commit = actions.commit;
    this.toPixels = actions.toPixels;
    this.noteId = `note-${(serial += 1)}`;
    this.sided = bySide(spec.kind);
    this.controls = Object.fromEntries(SIDES.map((side) => [side, new Control(this, side)]));
    if (!this.sided) this.controls.both = new Control(this, null);
    this.#note = h("p", { className: "note", id: this.noteId });
    this.#low = h("p", { className: "low" });
    this.follow = h("small");
    this.undo = h("button", { type: "button", className: "revert", text: "되돌리기", "aria-label": `${spec.label} 되돌리기`, on: { click: () => this.revert() } });
    this.element = h("div", { className: `field ${this.sided ? "sided" : "shared"}`, role: "group", "aria-label": spec.label, title: spec.key },
      h("div", { className: "label" }, h("span", { text: spec.label }), spec.hint && h("small", { text: spec.hint }), this.follow, this.undo),
      ...Object.values(this.controls).map(({ element }) => element), this.#low, this.#note);
  }

  get note() {
    return this.#note.textContent;
  }

  set note(text) {
    if (this.#note.textContent !== text) this.#note.textContent = text;
  }

  say(text) {
    this.note = text;
  }

  commit(sides, value, renew = false) {
    this.#commit(sides, this.spec.key, value, renew);
  }

  revert() {
    this.note = "";
    // 되돌리면 단추가 사라진다. 먼저 옮겨야 초점을 잃지 않고 ‘바꾼 것만’에서도 이 줄이 남는다.
    this.focus();
    this.commit(SIDES, null, true);
  }

  focus(side = "light") {
    const control = this.sided || this.#split ? this.controls[side] : this.controls.both;
    control.first.focus();
    this.element.scrollIntoView({ block: "center" });
  }

  matches(text) {
    return `${this.spec.label} ${this.spec.hint ?? ""} ${this.spec.key}`.toLowerCase().includes(text);
  }

  /** `values`와 `edits`는 라이트와 다크마다의 값, `low`는 이 색의 낮은 명암비를 적은 글이다. */
  sync(values, edits, low, renew) {
    const { key } = this.spec;
    this.changed = SIDES.some((side) => Object.hasOwn(edits[side], key));
    // 나뉜 칸을 고치는 동안 값이 같아졌다고 칸을 합치면 초점을 잃는다.
    if (!this.sided) this.#split = values.light[key] !== values.dark[key] || (this.#split && !renew && this.element.contains(document.activeElement));
    for (const [side, control] of Object.entries(this.controls)) {
      const from = side === "both" ? "light" : side;
      control.element.hidden = !this.sided && (side === "both") === this.#split;
      control.sync(values[from], Object.hasOwn(edits[from], key));
      if (renew) control.renew();
    }
    if (renew) this.note = "";
    this.element.classList.toggle("changed", this.changed);
    this.undo.hidden = !this.changed;
    const target = values.light[key]?.match(/^var\((--[\w-]+)\)$/)?.[1];
    this.follow.textContent = target && LABELS[target] ? `‘${LABELS[target]}’ 값을 따름` : "";
    this.#low.textContent = low;
  }
}
