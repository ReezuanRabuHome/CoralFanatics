import { describe, expect, test } from "vitest";
import { groupLabel, groupShown } from "@/lib/shop-groups";

describe("shop groups", () => {
  test("groupLabel keeps today's menu word until the group is renamed", () => {
    expect(groupLabel([{ slug: "marine-life", name: "Marine life", hidden: false }], "marine-life", "Marine Life")).toBe("Marine Life");
    expect(groupLabel([{ slug: "marine-life", name: "Ocean life", hidden: false }], "marine-life", "Marine Life")).toBe("Ocean life");
    expect(groupLabel([], "equipment", "Equipment")).toBe("Equipment");
  });

  test("groupShown is true when the group is missing or shown, false when hidden", () => {
    expect(groupShown([], "equipment")).toBe(true);
    expect(groupShown([{ slug: "equipment", name: "Equipment", hidden: false }], "equipment")).toBe(true);
    expect(groupShown([{ slug: "equipment", name: "Equipment", hidden: true }], "equipment")).toBe(false);
  });
});
