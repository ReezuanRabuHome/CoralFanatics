import { describe, expect, test } from "vitest";
import { suggestSku } from "@/modules/catalog/sku";

describe("suggestSku", () => {
  test("SKUs are built from the name and size", () => {
    expect(suggestSku("Ocellaris Clownfish", "Small", new Set())).toBe("OCE-CLO-SMA");
    expect(suggestSku("Red Sea Reef Salt", "20 kg bucket", new Set())).toBe("RED-SEA-REE-20");
    expect(suggestSku("  Tunze 6105!  ", "", new Set())).toBe("TUN-610");
  });

  test("a clash gets a number", () => {
    const taken = new Set(["OCE-CLO-SMA"]);
    expect(suggestSku("Ocellaris Clownfish", "Small", taken)).toBe("OCE-CLO-SMA-2");
    taken.add("OCE-CLO-SMA-2");
    expect(suggestSku("Ocellaris Clownfish", "Small", taken)).toBe("OCE-CLO-SMA-3");
  });

  test("SKUs are at most 40 characters", () => {
    const taken = new Set<string>();
    for (let i = 0; i < 1200; i++) taken.add(suggestSku("Abcdefghij Klmnopqrst Uvwxyzabcd", "Enormous", taken));
    for (const s of taken) expect(s.length).toBeLessThanOrEqual(40);
    expect(taken.size).toBe(1200);
    expect(suggestSku("ÄÄÄ", "", new Set())).toMatch(/^[A-Z0-9-]{1,40}$/);
  });
});
