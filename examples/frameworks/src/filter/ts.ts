// TypeScript로 만든 같은 필터
import { definePlugin } from "omgr";

interface Box { code: string }

function isRight(code: string): boolean {
  const digits = (code.match(/[0-9]/g) ?? []).map(Number);
  return digits.length > 1 && digits.reduce((sum, digit, at) => sum + digit * (at % 2 === 0 ? 1 : 3), 0) % 10 === 0;
}

export default definePlugin({
  id: "check.ts", version: "1.0.0", omgr: ">=0.20.0",
  setup: () => ({ filters: { digit: { label: "품번(TS)", options: [{ value: "right", label: "맞음" }, { value: "wrong", label: "틀림" }], test: (row: Box, value) => isRight(row.code) === (value === "right") } } }),
});
