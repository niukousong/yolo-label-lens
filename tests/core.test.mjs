import test from "node:test";
import assert from "node:assert/strict";
import { audit, cleaned, iou, IoU, MAX_CHARS, MAX_ROWS } from "../core.js";

const classes = ["纸盒", "玻璃瓶"];
const whole = "0 0.5 0.5 1 1";
const check = (input, threshold) => audit(input, classes, threshold);
const codes = text => check(text).issues.map(i => i.code);

test("保留 BOM、混合换行和空行之后的原文及行号", () => {
  const first = "\uFEFF  0\t.5  5E-1   +.2 1.   ";
  const result = check([first, "\r\n\t\r", "1 .2 .2 .1 .1", "\n"].join(""));
  assert.deepEqual(result.rows[0], {
    line: 1, raw: first, classId: 0, x: .5, y: .5, w: .2, h: 1, issues: [],
  });
  assert.deepEqual(result.rows.map(r => r.line), [1, 3]);
  assert.deepEqual(result.issues, []);
  assert.equal(cleaned(result), "0\t.5  5E-1   +.2 1.\n1 .2 .2 .1 .1\n");
});

test("空标注允许表示无目标图片", () => {
  assert.deepEqual(check("  \r\n\t\r\n"), { rows: [], issues: [] });
  assert.equal(cleaned(check("")), "");
  assert.equal(cleaned(check("bad")), "");
});

test("缺列、置信度列及分割多边形不会误作五列检测框", () => {
  for (const row of ["0 .5 .5 .2", whole + " 0.95", "0 0 0 1 0 1 1 0 1", "# comment"]) {
    assert.deepEqual(codes(row), ["format"]);
    assert.equal(check(row).rows[0].x, null);
  }
});

test("类别须为已定义的整数编号", () => {
  for (const id of ["-1", "2", "0.5", "1e0", "0x1", "9007199254740993"]) {
    assert.deepEqual(codes(id + " .5 .5 1 1"), ["class"]);
  }
  assert.equal(check("0.5 .5 .5 1 1").rows[0].classId, null);
  assert.equal(audit(whole, []).issues[0].code, "class");
  assert.equal(audit(whole, ["  "]).issues[0].code, "class");
});

test("拒绝非十进制、无限值及尾部杂字符，有效列仍可定位", () => {
  for (const bad of ["NaN", "Infinity", "1e999", "1/2", "0x0", ".3px", "0b0", ".", "0,2"]) {
    const { rows, issues } = check(`0 ${bad} 0.5 .2 .3`);
    assert.deepEqual(issues.map(i => i.code), ["number"]);
    assert.equal(rows[0].x, null);
    assert.equal(rows[0].y, .5);
  }
});

test("同一行的独立问题按原始行号汇总", () => {
  const { rows, issues } = check("\n9 .4 .5 0 .2\r\nno\n\n-1 nan .5 .1 .2");
  assert.deepEqual(issues, rows.flatMap(row => row.issues));
  assert.deepEqual(issues.map(i => [i.line, i.code]), [
    [2, "class"], [2, "size"], [3, "format"], [5, "class"], [5, "number"],
  ]);
  for (const issue of issues) assert.ok(issue.message.length);
});

test("正尺寸、完整外沿及浮点边界", () => {
  for (const coords of [".5 .5 0 .1", ".5 .5 .5 -.1"]) {
    assert.deepEqual(codes("0 " + coords), ["size"]);
  }
  for (const coords of [".1 .5 .21 .1", ".5 .99 .1 .03", ".5 .5 1.01 .2", "0 .3 1e-16 .2"]) {
    assert.deepEqual(codes("0 " + coords), ["bounds"]);
  }
  assert.deepEqual(codes(whole), []);
  assert.deepEqual(codes("0 .30000000000000004 .7 .6 .6"), []);
  assert.deepEqual(codes("0 .29999999999999994 .5 .6 .1"), []);
  assert.deepEqual(codes("0 .2999999 .5 .6 .1"), ["bounds"]);
});

test("IoU 对称，覆盖包含、部分交叠、接触和无效尺寸", () => {
  const a = { x: .25, y: .5, w: .5, h: 1 };
  const b = { ...a, x: .5 };
  assert.equal(IoU(a, a), 1);
  assert.equal(iou(a, b), 1 / 3);
  assert.equal(iou(b, a), iou(a, b));
  assert.equal(iou(a, { ...a, w: .25, h: .5 }), .25);
  assert.equal(iou(a, { ...a, x: .75 }), 0);
  assert.equal(iou(a, { ...a, h: -1 }), 0);
  assert.equal(iou(a, { ...a, w: NaN }), 0);
  assert.equal(iou(a, null), 0);
  const tiny = { ...a, w: 1e-220, h: 1e-210 };
  assert.equal(iou(tiny, tiny), 1);
});

test("达到阈值判重，不跨类别，保留首个合法行", () => {
  const a = "0 .25 .5 .5 1";
  const b = "0 .5 .5 .5 1";
  const c = "1 .25 .5 .5 1";
  const text = ["", a, c, b, a].join("\n");
  const result = check(text, 1 / 3);
  assert.deepEqual(result.issues.map(i => [i.line, i.code]), [[4, "duplicate"], [5, "duplicate"]]);
  assert.match(result.issues[0].message, /第 2 行/);
  assert.equal(cleaned(result), a + "\n" + c + "\n");
  assert.equal(check(text, 1 / 3 + .0001).issues.length, 1);
  assert.equal(check(text, 1).issues.length, 1);
});

test("默认阈值 0.85 有浮点容差", () => {
  assert.deepEqual(codes(whole + "\n0 .5 .5 .85 1"), ["duplicate"]);
  assert.deepEqual(codes(whole + "\n0 .5 .5 .84999 1"), []);
});

test("越界框和已丢弃的重复框不会连锁过滤其他框，导出可复验", () => {
  const a = "0 .2 .5 .4 .2";
  const b = "0 .3 .5 .4 .2";
  const c = "0 .4 .5 .4 .2";
  const result = check(["0 .19 .5 .4 .2", a, b, c].join("\n"), .5);
  const before = JSON.stringify(result);
  assert.deepEqual(result.issues.map(i => i.code), ["bounds", "duplicate"]);
  assert.equal(cleaned(result), a + "\n" + c + "\n");
  assert.equal(JSON.stringify(result), before);
  assert.deepEqual(check(cleaned(result), .5).issues, []);
});

test("参数类型、阈值和文本长度校验", () => {
  assert.throws(() => audit(null, classes), TypeError);
  assert.throws(() => audit(whole, "a"), TypeError);
  assert.throws(() => audit(whole, [null]), TypeError);
  for (const threshold of [0, -1, 1.1, NaN, Infinity, ".5"]) {
    assert.throws(() => check(whole, threshold), RangeError);
  }
  assert.throws(() => check(" ".repeat(MAX_CHARS + 1)), RangeError);
});

test("仅限制非空行，超限拒绝整个文件", () => {
  const input = "\n".repeat(MAX_ROWS + 1) + (whole + "\n").repeat(MAX_ROWS);
  const result = check(input);
  assert.equal(result.rows.length, MAX_ROWS);
  assert.equal(result.issues.length, MAX_ROWS - 1);
  assert.equal(result.rows[0].line, MAX_ROWS + 2);
  assert.throws(() => check(input + whole), RangeError);
});
