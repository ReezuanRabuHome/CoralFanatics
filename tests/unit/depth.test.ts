import { test } from "node:test";
import assert from "node:assert/strict";
import { depthAt } from "../../src/lib/depth.ts";

test("surface", () => {
  assert.deepEqual(depthAt(0), { mid: 0, deep: 0, snow: 0.2 });
});

test("bottom", () => {
  assert.deepEqual(depthAt(1), { mid: 1, deep: 1, snow: 1 });
});

test("clamps", () => {
  assert.deepEqual(depthAt(1.4), depthAt(1));
  assert.deepEqual(depthAt(-0.5), depthAt(0));
});

test("mid-dive", () => {
  const d = depthAt(0.5);
  assert.equal(d.mid, 1);
  assert.equal(d.deep, 0);
});
