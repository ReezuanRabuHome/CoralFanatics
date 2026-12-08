import { describe, expect, test } from "vitest";
import { CARE_BAR_SCALES, careLevel, sizeScale } from "@/modules/storefront/care-bars";
import { readFileSync } from "node:fs";

describe("the coral page's care bars", () => {
  test("every level the admin offers fills its share of the bar, lowest first", () => {
    expect(careLevel("lighting", "Low")).toEqual({ filled: 1, of: 5 });
    expect(careLevel("lighting", "Medium")).toEqual({ filled: 3, of: 5 });
    expect(careLevel("lighting", "High")).toEqual({ filled: 5, of: 5 });
    expect(careLevel("flow", "Low–Medium")).toEqual({ filled: 2, of: 5 });
    expect(careLevel("care", "Beginner")).toEqual({ filled: 1, of: 3 });
    expect(careLevel("care", "Expert")).toEqual({ filled: 3, of: 3 });
    expect(careLevel("growth", "Moderate")).toEqual({ filled: 2, of: 3 });
  });

  test("the scales are the admin's own choices (catalog/species.ts, read as text: it needs the database to load)", () => {
    const src = readFileSync("src/modules/catalog/species.ts", "utf8");
    const list = (xs: readonly string[]) => `[${xs.map((x) => `"${x}"`).join(", ")}]`;
    expect(src).toContain(`const LEVEL = ${list(CARE_BAR_SCALES.lighting)}`);
    expect(src).toContain(`lighting: LEVEL,\n  flow: LEVEL,`);
    expect(CARE_BAR_SCALES.flow).toEqual(CARE_BAR_SCALES.lighting);
    expect(src).toContain(`difficulty: ${list(CARE_BAR_SCALES.care)}`);
    expect(src).toContain(`growth: ${list(CARE_BAR_SCALES.growth)}`);
  });

  test("case, spaces and the kind of dash don't matter", () => {
    expect(careLevel("flow", "medium-high")).toEqual({ filled: 4, of: 5 });
    expect(careLevel("flow", " Medium – High ")).toEqual({ filled: 4, of: 5 });
    expect(careLevel("flow", "Medium to High")).toEqual({ filled: 4, of: 5 });
  });

  test("a missing or unknown value gives no bar", () => {
    expect(careLevel("lighting", undefined)).toBeNull();
    expect(careLevel("lighting", null)).toBeNull();
    expect(careLevel("lighting", "")).toBeNull();
    expect(careLevel("lighting", "Very bright")).toBeNull();
    expect(careLevel("growth", "Medium")).toBeNull();
  });
});

describe("the coral page's size bar", () => {
  test("reads the size the owner typed, in centimetres, on a scale that holds it", () => {
    expect(sizeScale("6 cm")).toEqual({ cm: 6, max: 10 });
    expect(sizeScale("about 4cm")).toEqual({ cm: 4, max: 5 });
    expect(sizeScale("2 cm")).toEqual({ cm: 2, max: 5 });
    expect(sizeScale("15 cm")).toEqual({ cm: 15, max: 20 });
    expect(sizeScale("40 mm")).toEqual({ cm: 4, max: 5 });
    expect(sizeScale("2 inch")).toEqual({ cm: 5.1, max: 10 });
    expect(sizeScale('3"')).toEqual({ cm: 7.6, max: 10 });
    expect(sizeScale("80 cm")).toEqual({ cm: 80, max: 90 });
  });

  test("a range is drawn at its larger end", () => {
    expect(sizeScale("3-5 cm")).toEqual({ cm: 5, max: 10 });
    expect(sizeScale("8 to 12cm")).toEqual({ cm: 12, max: 15 });
  });

  test("no size, or no unit to read it by, gives no bar", () => {
    expect(sizeScale(null)).toBeNull();
    expect(sizeScale("")).toBeNull();
    expect(sizeScale("6")).toBeNull();
    expect(sizeScale("small frag")).toBeNull();
    expect(sizeScale("0 cm")).toBeNull();
  });
});
