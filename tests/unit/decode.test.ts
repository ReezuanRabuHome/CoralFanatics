import { test } from "vitest";
import assert from "node:assert/strict";
import { scrambleFrame } from "../../src/lib/decode.ts";

test("progress 1 returns the code", () => {
  assert.equal(
    scrambleFrame("CF-SPS-0146", 1, () => 0),
    "CF-SPS-0146",
  );
});

test("prefix and dashes stay fixed", () => {
  const f = scrambleFrame("CF-SPS-0146", 0, () => 0.99);
  assert.equal(f.slice(0, 3), "CF-");
  assert.equal(f[6], "-");
  assert.equal(f.length, 11);
});

test("reveals left to right", () => {
  const f = scrambleFrame("CF-SPS-0146", 0.5, () => 0);
  assert.equal(f.slice(0, 7), "CF-SPS-");
  assert.notEqual(f.slice(-2), "46");
});
