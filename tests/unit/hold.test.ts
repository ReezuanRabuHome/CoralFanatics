import { test } from "vitest";
import assert from "node:assert/strict";
import { holdView, paymentPageEndsAt } from "../../src/lib/hold.ts";

test("start", () => {
  const v = holdView(0);
  assert.equal(v.label, "15:00");
  assert.equal(v.fraction, 1);
  assert.equal(v.warning, false);
  assert.equal(v.expired, false);
});

test("speed", () => {
  assert.equal(holdView(1000, { speed: 30 }).remainingSeconds, 870);
});

test("warning at two minutes", () => {
  assert.equal(holdView(780_000).warning, true);
  assert.equal(holdView(779_000).warning, false);
});

test("last second rounds up", () => {
  assert.equal(holdView(899_200).label, "00:01");
});

test("expired", () => {
  const v = holdView(900_000);
  assert.equal(v.expired, true);
  assert.equal(v.warning, false);
  assert.equal(v.fraction, 0);
  assert.equal(v.label, "00:00");
});

test("reduced steps per minute", () => {
  assert.equal(holdView(30_500, { reduced: true }).fraction, 1);
  assert.equal(holdView(61_000, { reduced: true }).fraction, 14 / 15);
});

test("HitPay's page closes before the hold: 2 minutes early, a quarter of a very short hold", () => {
  const end = new Date("2026-12-01T10:15:00.000Z");
  assert.equal(paymentPageEndsAt(end, 900).toISOString(), "2026-12-01T10:13:00.000Z");
  assert.equal(paymentPageEndsAt(end, 60).toISOString(), "2026-12-01T10:14:45.000Z");
  assert.equal(paymentPageEndsAt(end, 300).toISOString(), "2026-12-01T10:13:45.000Z");
  assert.equal(paymentPageEndsAt(end, 3600).toISOString(), "2026-12-01T10:13:00.000Z");
});
