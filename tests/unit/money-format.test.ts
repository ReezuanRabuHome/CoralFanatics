import { describe, expect, test } from "vitest";
import { formatPrice } from "@/lib/money";

describe("formatPrice", () => {
  test("positive amounts", () => {
    expect(formatPrice(35_500)).toBe("S$355.00");
    expect(formatPrice(5)).toBe("S$0.05");
  });

  test("a negative amount has its minus before the symbol, never inside it", () => {
    expect(formatPrice(-35_500)).toBe("−S$355.00");
    expect(formatPrice(-1_000)).toBe("−S$10.00");
    expect(formatPrice(-35_500)).not.toContain("S-");
  });

  test("zero is S$0.00, also when it is a negative zero (a minus of nothing refunded)", () => {
    expect(formatPrice(0)).toBe("S$0.00");
    expect(formatPrice(-0)).toBe("S$0.00");
  });
});
