import assert from "node:assert/strict";
import { test } from "node:test";
import { neutralize, toHtml, toTsv } from "../copy.js";

const text = (value) => ({ text: value, numeric: false });
const number = (value) => ({ text: value, numeric: true });

test("탭, 줄바꿈과 따옴표가 있는 값만 따옴표로 감싼다", () => {
  assert.equal(
    toTsv([[text("0002"), text("가\t나"), text("첫 줄\n둘째 줄")], [text('19" 모니터'), text(""), number("3")]]),
    '0002\t"가\t나"\t"첫 줄\n둘째 줄"\n"19"" 모니터"\t\t3',
  );
});

test("수식으로 시작하는 문자열만 막고 숫자 값은 유지한다", () => {
  for (const value of ["=1+1", "+1", "-1", "@SUM(A1)", " =1+1", "\t=1+1", "＝1+1"]) {
    assert.equal(neutralize(text(value)), `'${value}`);
  }
  assert.equal(neutralize(number("-2")), "-2");
  assert.equal(neutralize(number("-1,200")), "-1,200");
  // 숫자 값이라도 표시 함수가 수식 모양으로 바꾼 것은 막는다.
  assert.equal(neutralize(number("=2")), "'=2");
  assert.equal(neutralize(text("도서-1")), "도서-1");
});

test("HTML 표에서 값은 글자로만 남는다", () => {
  const html = toHtml([[text('<img src=x onerror="a">&'), number("-2")], [text("=1+1"), text("가\n나")]]);
  assert.ok(html.includes("&lt;img src=x onerror=&quot;a&quot;&gt;&amp;"));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("<td>-2</td>"));
  assert.ok(html.includes(">'=1+1</td>"));
  assert.ok(html.includes("가<br>나"));
});
