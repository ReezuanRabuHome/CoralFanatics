import { describe, expect, test } from "vitest";
import { ADJUST_REASONS, rollUpStock, stockState } from "@/modules/inventory/stock";

const v = (onHand: number, reserved = 0, lowStockThreshold = 0) => ({ onHand, reserved, lowStockThreshold });

describe("stockState (one size)", () => {
  test("out when nothing is available, even with units reserved", () => {
    expect(stockState(v(0))).toBe("out");
    expect(stockState(v(3, 3, 5))).toBe("out");
  });
  test("low when a threshold is set and available is at or under it", () => {
    expect(stockState(v(5, 0, 5))).toBe("low");
    expect(stockState(v(6, 2, 5))).toBe("low");
    expect(stockState(v(6, 0, 5))).toBe("ok");
  });
  test("a threshold of 0 never makes a size low", () => {
    expect(stockState(v(1, 0, 0))).toBe("ok");
  });
});

describe("rollUpStock (a product)", () => {
  test("sums available, reserved and on hand", () => {
    expect(rollUpStock([v(5, 1), v(8, 2)])).toMatchObject({ available: 10, reserved: 3, onHand: 13 });
  });
  test("out only when every size is out", () => {
    expect(rollUpStock([v(0), v(0, 0, 3)]).state).toBe("out");
    expect(rollUpStock([v(0), v(4)]).state).toBe("ok");
  });
  test("low when any size with a threshold is at or under it and the product isn't out", () => {
    expect(rollUpStock([v(2, 0, 2), v(9)]).state).toBe("low");
    // A sold-out size with a threshold counts as under it while another size still has stock.
    expect(rollUpStock([v(0, 0, 2), v(9)]).state).toBe("low");
    expect(rollUpStock([v(3, 0, 2), v(9)]).state).toBe("ok");
  });
  test("a product with no sizes has nothing available", () => {
    expect(rollUpStock([])).toMatchObject({ available: 0, state: "out" });
  });
});

describe("ADJUST_REASONS", () => {
  test("each reason maps to its movement type and sign", () => {
    expect(ADJUST_REASONS.received).toMatchObject({ type: "RECEIVED", sign: 1 });
    expect(ADJUST_REASONS.in_store_sale).toMatchObject({ type: "SALE_IN_STORE", sign: -1 });
    expect(ADJUST_REASONS.damaged).toMatchObject({ type: "DAMAGE", sign: -1 });
    expect(ADJUST_REASONS.livestock_loss).toMatchObject({ type: "LIVESTOCK_LOSS", sign: -1, livestockOnly: true });
    expect(ADJUST_REASONS.return).toMatchObject({ type: "RETURN", sign: 1 });
    expect(ADJUST_REASONS.count).toMatchObject({ type: "ADJUSTMENT", sign: 0 });
  });
  test("only livestock loss is livestock-only, and every reason has a label", () => {
    for (const [k, r] of Object.entries<{ label: string; livestockOnly?: boolean }>(ADJUST_REASONS)) {
      expect(r.label.length).toBeGreaterThan(0);
      expect(Boolean(r.livestockOnly)).toBe(k === "livestock_loss");
    }
  });
});
