// 자료를 밖으로 내보내는 길마다의 제한. 화면은 미리 알릴 뿐이고 서버가 다시 확인한다.

export const FORMATS = ["xlsx", "csv", "json"];
export const EGRESS = ["copy", "drag", ...FORMATS, "print"];
const REASONS = ["none", "optional", "required"];

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const OPEN = Object.freeze({ allowed: true, max: Infinity, reason: "none", approval: false });

function ruleOf(value) {
  if (value === undefined || value === true) return OPEN;
  // 모양을 알 수 없는 제한은 막힌 것으로 본다.
  if (!isObject(value)) return { ...OPEN, allowed: false };
  const { max = Infinity, reason = "none", approval = false } = value;
  const known = (max === Infinity || (Number.isSafeInteger(max) && max >= 0)) && REASONS.includes(reason) && typeof approval === "boolean";
  return known ? { allowed: true, max, reason, approval } : { ...OPEN, allowed: false };
}

const narrower = (rules) => rules.reduce((one, other) => ({
    allowed: one.allowed && other.allowed,
    max: Math.min(one.max, other.max),
    reason: REASONS[Math.max(REASONS.indexOf(one.reason), REASONS.indexOf(other.reason))],
    approval: one.approval || other.approval,
  }), OPEN);

/** 플러그인이 더한 형식을 따로 정하지 않았으면 기본 형식 세 가지의 제한을 모두 따른다. 더한 형식이 막아 둔 길을 열지 않는다. */
const within = (source, name) => (name.includes("/") && source[name] === undefined ? narrower(FORMATS.map((format) => ruleOf(source[format]))) : ruleOf(source[name]));

/** 옵션과 서버의 제한 가운데 더 좁은 쪽 */
export function egressRule(name, ...sources) {
  return narrower(sources.filter(isObject).map((source) => within(source, name)));
}

export function readEgress(egress, check) {
  if (egress === undefined || egress === null) return {};
  check(isObject(egress), "egress");
  for (const [name, rule] of Object.entries(egress)) {
    const path = `egress.${name}`;
    check(EGRESS.includes(name) || name.includes("/"), path);
    if (typeof rule === "boolean") continue;
    check(isObject(rule), path);
    const { max, reason, approval, ...rest } = rule;
    check(Object.keys(rest).length === 0, path);
    check(max === undefined || (Number.isSafeInteger(max) && max > 0), `${path}.max`);
    // 복사와 끌기에는 사유나 승인을 물을 자리가 없다.
    const file = !["copy", "drag"].includes(name);
    check(reason === undefined || (file && REASONS.includes(reason)), `${path}.reason`);
    check(approval === undefined || (file && typeof approval === "boolean"), `${path}.approval`);
  }
  return structuredClone(egress);
}
