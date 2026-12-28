import test from "node:test";
import assert from "node:assert/strict";
import { audit, cleaned, reviewChoices, reviewCounts } from "../core.js";
import { labels, names } from "../sample.js";

const example = decisions => audit(labels, names.split(","), .85, decisions);
const choose = (action, peerLine = 1) => new Map([[7, { action, peerLine }]]);

test("sample reports the original peer and unrounded IoU, excluding pending rows", () => {
  const r = example();
  assert.equal(r.issues[0].peerLine, 1);
  assert.equal(r.issues[0].iou.toFixed(3), "0.914");
  assert.equal(cleaned(r), labels.split("\n").slice(0, 6).join("\n") + "\n");
  assert.deepEqual(reviewCounts(r), {total: 9, exported: 6, pending: 3, kept: 0, excluded: 0});
});

test("keep includes the exact original line, but preserves the overlap finding", () => {
  const kept = example(choose("keep"));
  assert.deepEqual(reviewCounts(kept), {total: 9, exported: 7, pending: 2, kept: 1, excluded: 0});
  assert.deepEqual(kept.issues, example().issues);
  assert.equal(kept.rows[6].decision, "keep");
  assert.equal(cleaned(kept), labels.split("\n").slice(0, 7).join("\n") + "\n");
  assert.deepEqual(example(reviewChoices(kept)), kept);
});

test("explicit exclusion completes review, undo returns to pending", () => {
  const excluded = example(choose("exclude"));
  assert.deepEqual(reviewCounts(excluded), {total: 9, exported: 6, pending: 2, kept: 0, excluded: 1});
  assert.equal(cleaned(excluded), cleaned(example()));
  const decisions = reviewChoices(excluded);
  decisions.delete(7);
  assert.deepEqual(example(decisions), example());
  assert.equal(excluded.rows[6].decision, "exclude");
});

test("a stale peer, unknown decision, or invalid geometry cannot force export", () => {
  for (const d of [choose("keep", 2), choose("other")]) {
    d.set(8, {peerLine: 1, action: "keep"});
    d.set(9, {peerLine: 1, action: "keep"});
    assert.deepEqual(example(d), example());
  }
});

test("rechecking the retained boxes catches new overlaps without reusing old decisions", () => {
  const a = "0 .2 .5 .4 .2", b = "0 .3 .5 .4 .2", c = "0 .4 .5 .4 .2";
  const run = choices => audit([a, "", b, c, c].join("\r\n"), ["test"], .5, choices);
  const before = run(new Map([[5, {peerLine: 4, action: "exclude"}]]));
  assert.equal(before.rows[3].decision, "exclude");
  const changes = reviewChoices(before);
  changes.set(3, {peerLine: 1, action: "keep"});
  const after = run(changes);
  assert.deepEqual(after.issues.map(i => [i.line, i.peerLine]), [[3, 1], [4, 3], [5, 3]]);
  assert.equal(after.rows[3].decision, undefined);
  assert.equal(cleaned(after), a + "\n" + b + "\n");
  const undo = reviewChoices(after);
  undo.delete(3);
  assert.deepEqual(run(undo), run());
});
