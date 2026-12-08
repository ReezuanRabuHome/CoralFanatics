import { describe, expect, test } from "vitest";
import { deliveryRule, listedSince, outletToday, todayFacts } from "@/modules/storefront/today";
import { singaporeClock } from "@/modules/checkout/rules";
import { deliveryFeeAt } from "@/modules/checkout/fees";
import { CHANGI, YISHUN } from "./outlet-fixtures";

/** Singapore wall-clock time as a UTC instant (UTC+8). */
const sg = (iso: string) => new Date(`${iso}+08:00`);

describe("the homepage's today strip", () => {
  test("the Singapore clock: weekday, tomorrow and minutes, across UTC midnight", () => {
    // 8 Dec 2026 is a Tuesday. 01:30 in Singapore is still Monday 7 Dec in UTC.
    expect(singaporeClock(sg("2026-12-08T01:30:00"))).toEqual({ day: "Tuesday", tomorrow: "Wednesday", minutes: 90 });
    expect(singaporeClock(sg("2026-12-13T23:59:00"))).toEqual({ day: "Sunday", tomorrow: "Monday", minutes: 23 * 60 + 59 });
  });

  test("an outlet reads from its own hours: before opening, open, after closing, closed today", () => {
    expect(outletToday("Changi Road", CHANGI.hours, sg("2026-12-08T10:00:00"))).toBe("Changi Road open today, 12pm to 8pm");
    expect(outletToday("Changi Road", CHANGI.hours, sg("2026-12-08T12:00:00"))).toBe("Changi Road open today until 8pm");
    expect(outletToday("Changi Road", CHANGI.hours, sg("2026-12-08T19:59:00"))).toBe("Changi Road open today until 8pm");
    expect(outletToday("Changi Road", CHANGI.hours, sg("2026-12-08T20:00:00"))).toBe("Changi Road open tomorrow from 12pm");
    // Yishun is closed on Sunday; on Saturday evening it is closed until Monday.
    expect(outletToday("Yishun", YISHUN.hours, sg("2026-12-13T15:00:00"))).toBe("Yishun closed today");
    expect(outletToday("Yishun", YISHUN.hours, sg("2026-12-12T19:30:00"))).toBe("Yishun closed now");
    expect(outletToday("Yishun", YISHUN.hours, sg("2026-12-12T13:00:00"))).toBe("Yishun open today until 7pm");
  });

  test("the delivery rule is written from the fee numbers", () => {
    expect(deliveryRule({ feeCents: 1500, freeFromCents: 20000 })).toBe("Delivery S$15, free from S$200");
    expect(deliveryRule({ feeCents: 0, freeFromCents: 20000 })).toBe("Free delivery");
  });

  test("the delivery rule says what checkout charges: free from S$0 means free delivery", () => {
    // Checkout charges nothing when the items total at least the free-from amount, so a free-from of 0 is always free.
    expect(deliveryRule({ feeCents: 1250, freeFromCents: 0 })).toBe("Free delivery");
    expect(deliveryRule({ feeCents: 0, freeFromCents: 0 })).toBe("Free delivery");
    for (const fee of [
      { feeCents: 1500, freeFromCents: 20000 },
      { feeCents: 1250, freeFromCents: 0 },
      { feeCents: 0, freeFromCents: 20000 },
      { feeCents: 0, freeFromCents: 0 },
      { feeCents: 990, freeFromCents: 1 },
    ]) {
      const text = deliveryRule(fee);
      if (deliveryFeeAt(fee, 0) === 0) {
        expect(text).toBe("Free delivery");
      } else {
        // The fee it names is charged below the free-from amount it names, and nothing from there up.
        expect(text).toMatch(/^Delivery S\$[\d.]+, free from S\$[\d.]+$/);
        expect(deliveryFeeAt(fee, fee.freeFromCents - 1)).toBe(fee.feeCents);
        expect(deliveryFeeAt(fee, fee.freeFromCents)).toBe(0);
      }
    }
  });

  test("the facts: new corals (left out at 0), each outlet in order, then delivery", () => {
    const base = { now: sg("2026-12-13T14:00:00"), outlets: [CHANGI, YISHUN], deliveryFee: { feeCents: 1500, freeFromCents: 20000 } };
    expect(todayFacts({ ...base, newCoralCount: 6 })).toEqual([
      "6 corals listed in the last 7 days",
      "Changi Road open today until 8pm",
      "Yishun closed today",
      "Delivery S$15, free from S$200",
    ]);
    expect(todayFacts({ ...base, newCoralCount: 1 })[0]).toBe("1 coral listed in the last 7 days");
    expect(todayFacts({ ...base, newCoralCount: 0 })[0]).toBe("Changi Road open today until 8pm");
  });

  test("the last 7 days start at midnight in Singapore six days before today", () => {
    expect(listedSince(sg("2026-12-08T01:30:00")).toISOString()).toBe(sg("2026-12-02T00:00:00").toISOString());
    expect(listedSince(sg("2026-12-08T23:30:00"), 1).toISOString()).toBe(sg("2026-12-08T00:00:00").toISOString());
  });
});
