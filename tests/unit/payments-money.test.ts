import { describe, expect, test } from "vitest";
import { fromHitPayAmount, toHitPayAmount } from "@/modules/payments/money";
import { formatSgtExpiry } from "@/modules/payments/hitpay";

describe("toHitPayAmount", () => {
  test.each([
    [0, "0.00"],
    [5, "0.05"],
    [50, "0.50"],
    [59900, "599.00"],
    [59905, "599.05"],
    [123456789, "1234567.89"],
  ])("%i cents is %s", (cents, out) => expect(toHitPayAmount(cents)).toBe(out));

  test.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("throws on %s", (bad) => expect(() => toHitPayAmount(bad)).toThrow());
  test("throws on a non-number", () => expect(() => toHitPayAmount("5" as unknown as number)).toThrow());
});

describe("fromHitPayAmount", () => {
  test.each([
    ["599.00", 59900],
    ["599", 59900],
    ["599.5", 59950],
    ["0.05", 5],
    ["0", 0],
    ["0.5", 50],
    ["1234567.89", 123456789],
  ])("%s is %i cents", (s, cents) => expect(fromHitPayAmount(s)).toBe(cents));

  test.each(["", "-1", "-0.50", "1e3", "1.005", "1.", ".5", " 5", "5 ", "abc", "1,000.00", "+5", "99999999999999999999"])("throws on %j", (bad) =>
    expect(() => fromHitPayAmount(bad)).toThrow(),
  );
  test("throws on a non-string", () => expect(() => fromHitPayAmount(5 as unknown as string)).toThrow());
});

describe("formatSgtExpiry", () => {
  test("writes Singapore time (UTC+8) as YYYY-MM-DD HH:mm:ss", () => {
    expect(formatSgtExpiry(new Date("2026-12-01T10:30:05Z"))).toBe("2026-12-01 18:30:05");
  });
  test("rolls over midnight and the year", () => {
    expect(formatSgtExpiry(new Date("2026-12-31T16:00:00Z"))).toBe("2027-01-01 00:00:00");
  });
  test("throws on an invalid date", () => expect(() => formatSgtExpiry(new Date("nope"))).toThrow());
});
