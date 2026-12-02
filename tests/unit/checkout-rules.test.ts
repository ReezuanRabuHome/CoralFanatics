import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { fulfilment } from "@/config/placeholders";
import { deliveryFeeFor, freeDeliveryShortfall } from "@/modules/checkout/fees";
import {
  checkoutDates,
  collectionWindowsFor,
  computeTotals,
  isPostalCode,
  normalisePhone,
  orderCookieSecure,
  termsVersion,
  windowsFor,
} from "@/modules/checkout/rules";

/** A moment given in Singapore time (UTC+8). */
const sgt = (local: string) => new Date(`${local}+08:00`);
const values = (d: { value: string }[]) => d.map((x) => x.value);
const [EARLY, LATE] = fulfilment.collectionSlots as [string, string];

describe("checkout dates", () => {
  test("six Singapore days; collection starts today while a window is still open, delivery starts tomorrow", () => {
    const now = sgt("2026-12-01T10:00:00");
    expect(values(checkoutDates(now, "COLLECTION"))).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(values(checkoutDates(now, "DELIVERY"))).toEqual(["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"]);
    expect(checkoutDates(now)).toEqual(checkoutDates(now, "COLLECTION"));
  });

  test("today is offered for collection until 2 hours before the last window ends", () => {
    expect(values(checkoutDates(sgt("2026-12-01T17:59:59"), "COLLECTION"))[0]).toBe("2026-12-01");
    expect(values(checkoutDates(sgt("2026-12-01T18:00:00"), "COLLECTION"))[0]).toBe("2026-12-02");
    expect(checkoutDates(sgt("2026-12-01T18:00:00"), "COLLECTION")).toHaveLength(6);
  });

  test("days follow Singapore, not UTC", () => {
    // 00:30 on 2 Dec in Singapore is still 1 Dec in UTC.
    const now = sgt("2026-12-02T00:30:00");
    expect(now.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(values(checkoutDates(now, "COLLECTION"))[0]).toBe("2026-12-02");
    expect(values(checkoutDates(now, "DELIVERY"))[0]).toBe("2026-12-03");
  });

  test("labels name the weekday and the date", () => {
    const [first] = checkoutDates(sgt("2026-12-01T10:00:00"), "COLLECTION");
    expect(first!.label).toMatch(/Tuesday/);
    expect(first!.label).toMatch(/1 December/);
  });
});

describe("collection windows", () => {
  test("same-day windows close 2 hours before they end", () => {
    expect(collectionWindowsFor("2026-12-01", sgt("2026-12-01T13:59:00"))).toEqual([EARLY, LATE]);
    expect(collectionWindowsFor("2026-12-01", sgt("2026-12-01T14:00:00"))).toEqual([LATE]);
    expect(collectionWindowsFor("2026-12-01", sgt("2026-12-01T18:00:00"))).toEqual([]);
  });

  test("later days have every window; days outside the six, and nonsense, have none", () => {
    const now = sgt("2026-12-01T19:00:00");
    expect(collectionWindowsFor("2026-12-02", now)).toEqual([EARLY, LATE]);
    expect(collectionWindowsFor("2026-12-07", now)).toEqual([EARLY, LATE]);
    expect(collectionWindowsFor("2026-12-08", now)).toEqual([]);
    expect(collectionWindowsFor("2026-11-30", now)).toEqual([]);
    for (const bad of ["", "2026-13-01", "2026-02-30", "tomorrow", "2026-12-2"]) expect(collectionWindowsFor(bad, now)).toEqual([]);
  });

  test("delivery has every window from tomorrow, never today", () => {
    const now = sgt("2026-12-01T09:00:00");
    expect(windowsFor("DELIVERY", "2026-12-01", now)).toEqual([]);
    expect(windowsFor("DELIVERY", "2026-12-02", now)).toEqual([EARLY, LATE]);
    expect(windowsFor("DELIVERY", "2026-12-08", now)).toEqual([]);
    expect(windowsFor("COLLECTION", "2026-12-01", now)).toEqual([EARLY, LATE]);
  });
});

describe("totals", () => {
  test("collection is free; delivery adds the configured fee below the free-delivery amount; no GST", () => {
    const lines = [
      { unitCents: 12_000, qty: 1 },
      { unitCents: 2_550, qty: 3 },
    ];
    expect(computeTotals(lines, "COLLECTION")).toEqual({ subtotalCents: 19_650, deliveryFeeCents: 0, gstCents: 0, totalCents: 19_650 });
    expect(computeTotals(lines, "DELIVERY")).toEqual({ subtotalCents: 19_650, deliveryFeeCents: 1_500, gstCents: 0, totalCents: 21_150 });
  });

  test("totals stay whole cents", () => {
    const t = computeTotals([{ unitCents: 1, qty: 99 }], "COLLECTION");
    expect(Number.isInteger(t.totalCents)).toBe(true);
    expect(t.totalCents).toBe(99);
  });
});

describe("delivery fee (owner, 2 Dec 2026)", () => {
  test("the rule lives in the confirmed fulfilment facts: S$15, free from S$200", () => {
    expect(fulfilment.deliveryFee).toEqual({ feeCents: 1_500, freeFromCents: 20_000 });
  });

  test("S$15 below S$200 of items, free at S$200.00 exactly and above, nothing for collection", () => {
    expect(deliveryFeeFor("DELIVERY", 19_999)).toBe(1_500);
    expect(deliveryFeeFor("DELIVERY", 20_000)).toBe(0);
    expect(deliveryFeeFor("DELIVERY", 50_000)).toBe(0);
    expect(deliveryFeeFor("DELIVERY", 0)).toBe(1_500);
    expect(deliveryFeeFor("COLLECTION", 19_999)).toBe(0);
    expect(deliveryFeeFor("COLLECTION", 100)).toBe(0);
    expect(computeTotals([{ unitCents: 19_999, qty: 1 }], "DELIVERY").deliveryFeeCents).toBe(1_500);
    expect(computeTotals([{ unitCents: 10_000, qty: 2 }], "DELIVERY")).toEqual({ subtotalCents: 20_000, deliveryFeeCents: 0, gstCents: 0, totalCents: 20_000 });
  });

  test("how much more is needed for free delivery", () => {
    expect(freeDeliveryShortfall(19_999)).toBe(1);
    expect(freeDeliveryShortfall(15_000)).toBe(5_000);
    expect(freeDeliveryShortfall(20_000)).toBe(0);
    expect(freeDeliveryShortfall(25_000)).toBe(0);
  });
});

describe("terms version", () => {
  test("the first 12 hex characters of the text's SHA-256", () => {
    const text = "Livestock terms v1";
    expect(termsVersion(text)).toBe(createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12));
    expect(termsVersion(text)).toMatch(/^[0-9a-f]{12}$/);
    expect(termsVersion(text)).toBe(termsVersion(text));
    expect(termsVersion(text + ".")).not.toBe(termsVersion(text));
  });
});

describe("contact details", () => {
  test("Singapore phone numbers are stored as +65 and 8 digits", () => {
    expect(normalisePhone("8123 4567")).toBe("+6581234567");
    expect(normalisePhone("+65 9123 4567")).toBe("+6591234567");
    expect(normalisePhone("+6561234567")).toBe("+6561234567");
    expect(normalisePhone(" 3123 4567 ")).toBe("+6531234567");
    for (const bad of ["71234567", "1234567", "812345678", "+66 8123 4567", "65 8123 4567", "8123-4567x", "abc", ""])
      expect(normalisePhone(bad), bad).toBeNull();
  });

  test("postal codes are 6 digits", () => {
    expect(isPostalCode("018956")).toBe(true);
    for (const bad of ["18956", "0189567", "01895a", " 018956", ""]) expect(isPostalCode(bad), bad).toBe(false);
  });
});

describe("the order cookie's Secure flag", () => {
  test("Secure whenever the shop is served over https, and in any production build that isn't on this machine", () => {
    expect(orderCookieSecure("https://coralfanatics.com.sg", "production")).toBe(true);
    expect(orderCookieSecure("https://staging.coralfanatics.com.sg", "development")).toBe(true);
    // A production build with a plain-http address that isn't local still gets Secure (the cookie then needs https).
    expect(orderCookieSecure("http://coralfanatics.com.sg", "production")).toBe(true);
    // A production build run on this machine over http (the journeys, CI): Safari's engine drops Secure cookies there.
    expect(orderCookieSecure("http://localhost:3000", "production")).toBe(false);
    expect(orderCookieSecure("http://127.0.0.1:3000", "production")).toBe(false);
    expect(orderCookieSecure("http://localhost:3000", "development")).toBe(false);
    // An address that can't be read is treated as production-safe.
    expect(orderCookieSecure("not a url", "production")).toBe(true);
  });
});
