// 계층에서 행을 옮기는 계산. 화면과 자료 연결이 함께 쓴다.

/** 형제 사이의 자리. null이면 순서는 정하지 않고 부모만 바꾼다. */
export const PLACES = ["first", "last", "before", "after"];

/** `key`가 `above`의 아래에 있는지. 자기 자신도 아래로 본다. 순환하는 자료에서도 멈춘다. */
export function isUnder(key, above, parentOf) {
  const seen = new Set();
  for (let at = key; at !== null && at !== undefined && !seen.has(at); at = parentOf(at)) {
    if (above.has(at)) return true;
    seen.add(at);
  }
  return false;
}

/** 상위 행을 함께 골랐으면 그 하위 행은 따라가므로 뺀다. */
export function topmost(keys, parentOf) {
  const chosen = new Set(keys);
  return [...chosen].filter((key) => !isUnder(parentOf(key) ?? null, chosen, parentOf));
}

/** 여러 행을 한 자리로 옮기는 일을 한 행씩의 이동으로 푼다. 차례로 하면 받은 순서대로 놓인다. */
export function chain(keys, { parent, place, near }) {
  return keys.map((key, at) => (at > 0 && (place === "first" || place === "after")
    ? { key, parent, place: "after", near: keys[at - 1] }
    : { key, parent, place, near }));
}

/** 옮기는 행을 기준으로 삼은 자리를 남아 있을 형제로 바꿔 적는다. 옮기는 행을 먼저 빼면 기준이 사라진다. */
export function anchor({ parent, place, near }, keys, siblings) {
  if (near === null || !keys.includes(near)) return { parent, place, near };
  const at = siblings.indexOf(near);
  const stays = (key) => !keys.includes(key);
  const next = place === "before" ? siblings.slice(at + 1).find(stays) : siblings.slice(0, Math.max(at, 0)).findLast(stays);
  return next === undefined ? { parent, place: place === "before" ? "last" : "first", near: null } : { parent, place, near: next };
}

/** 지금 자리로 되돌리는 이동. `keys`는 화면의 순서여야 한다. 앞의 형제를 모르면 뒤의 형제로 적고, 둘 다 모르면 순서를 적지 않는다. */
export function wayBack(keys, { parentOf, before, after = () => undefined }) {
  return keys.map((key) => {
    const parent = parentOf(key) ?? null;
    const last = before(key);
    if (last === undefined) {
      const next = after(key, keys);
      return next === undefined ? { key, parent, place: null, near: null } : { key, parent, place: "before", near: next };
    }
    return last === null ? { key, parent, place: "first", near: null } : { key, parent, place: "after", near: last };
  });
}

/** 한 부모 아래의 순서에 이동을 적용한다. 다른 부모로 가는 것은 뺀다. */
export function arrange(siblings, moves, parent) {
  const list = [...siblings];
  for (const { key, parent: to, place, near } of moves) {
    const from = list.indexOf(key);
    if (from >= 0) list.splice(from, 1);
    if (to !== parent) continue;
    // 순서를 정하지 않은 이동은 있던 자리를 지킨다.
    if (place === null && from >= 0) {
      list.splice(from, 0, key);
      continue;
    }
    const at = near === null ? -1 : list.indexOf(near);
    if (place === "first") list.unshift(key);
    else if (at < 0 || !["before", "after"].includes(place)) list.push(key);
    else list.splice(place === "before" ? at : at + 1, 0, key);
  }
  return list;
}

/** 아무것도 바뀌지 않는 이동인지 */
export function isSame(moves, { parentOf, childrenOf }) {
  if (moves.some(({ key, parent }) => (parentOf(key) ?? null) !== parent)) return false;
  return [...new Set(moves.map(({ parent }) => parent))].every((parent) => {
    const siblings = childrenOf(parent);
    return arrange(siblings, moves, parent).every((key, at) => siblings[at] === key);
  });
}
