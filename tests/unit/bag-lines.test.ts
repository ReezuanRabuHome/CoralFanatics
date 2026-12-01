import { describe, expect, test } from "vitest";
import { MAX_BAG_LINES, parseBagLines } from "@/modules/storefront/bag-lines";

describe("parseBagLines", () => {
  test("keeps well-formed specimen and variant lines", () => {
    expect(
      parseBagLines([
        { kind: "specimen", code: "CF-SPS-0142" },
        { kind: "variant", variantId: "abc123", qty: 3 },
      ]),
    ).toEqual([
      { kind: "specimen", code: "CF-SPS-0142" },
      { kind: "variant", variantId: "abc123", qty: 3 },
    ]);
  });

  test("a coral code is upper-cased and trimmed", () => {
    expect(parseBagLines([{ kind: "specimen", code: " cf-sps-0142 " }])).toEqual([{ kind: "specimen", code: "CF-SPS-0142" }]);
  });

  test("anything that is not a list gives an empty bag", () => {
    for (const bad of [null, undefined, "x", 5, {}, { lines: [] }]) expect(parseBagLines(bad)).toEqual([]);
  });

  test("malformed lines are dropped, good ones kept", () => {
    const out = parseBagLines([
      null,
      "CF-SPS-0142",
      [],
      { kind: "specimen" },
      { kind: "specimen", code: 12 },
      { kind: "specimen", code: "" },
      { kind: "specimen", code: "CF SPS; DROP" },
      { kind: "specimen", code: "x".repeat(41) },
      { kind: "variant", variantId: "", qty: 1 },
      { kind: "variant", variantId: 7, qty: 1 },
      { kind: "variant", variantId: "has space", qty: 1 },
      { kind: "variant", variantId: "ok", qty: "2" },
      { kind: "other", code: "CF-SPS-0142" },
      { kind: "variant", variantId: "good", qty: 2 },
    ]);
    expect(out).toEqual([{ kind: "variant", variantId: "good", qty: 2 }]);
  });

  test("a quantity must be a whole number from 1 up, and is held at 99", () => {
    for (const qty of [0, -1, 1.5, NaN, Infinity]) expect(parseBagLines([{ kind: "variant", variantId: "v", qty }]), String(qty)).toEqual([]);
    for (const qty of [1, 99]) expect(parseBagLines([{ kind: "variant", variantId: "v", qty }])).toEqual([{ kind: "variant", variantId: "v", qty }]);
    // A larger one is held at 99, not dropped: the line is never lost for being large.
    expect(parseBagLines([{ kind: "variant", variantId: "v", qty: 150 }])).toEqual([{ kind: "variant", variantId: "v", qty: 99 }]);
  });

  test("a price, title or photo sent with a line is not kept", () => {
    const [line] = parseBagLines([{ kind: "variant", variantId: "v", qty: 1, priceCents: 1, title: "Free", photo: "x" }]);
    expect(Object.keys(line!).sort()).toEqual(["kind", "qty", "variantId"]);
    const [coral] = parseBagLines([{ kind: "specimen", code: "CF-SPS-0142", unitCents: 1 }]);
    expect(Object.keys(coral!).sort()).toEqual(["code", "kind"]);
  });

  test("at most 50 lines are read", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ kind: "variant", variantId: `v${i}`, qty: 1 }));
    expect(MAX_BAG_LINES).toBe(50);
    expect(parseBagLines(many)).toHaveLength(50);
  });
});
