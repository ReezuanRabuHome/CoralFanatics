import { describe, expect, test } from "vitest";
import { nextStatus, type CoralAction, type CoralState } from "@/modules/livestock/transitions";

const state = (s: Partial<CoralState> = {}): CoralState => ({
  status: "AVAILABLE",
  soldChannel: null,
  unavailableReason: null,
  firstPublishedAt: new Date("2026-11-01"),
  photoCount: 1,
  ...s,
});
const draft = (s: Partial<CoralState> = {}) => state({ status: "DRAFT", firstPublishedAt: null, ...s });

describe("publish and unpublish", () => {
  test("a draft without photos can't be published", () => {
    expect(nextStatus(draft({ photoCount: 0 }), "publish")).toEqual({ ok: false, reason: "Add at least one photo before publishing." });
  });

  test("a draft with a photo publishes", () => {
    expect(nextStatus(draft(), "publish")).toEqual({ ok: true, to: "AVAILABLE", permission: "catalog.publish" });
  });

  test("an available coral can be unpublished", () => {
    expect(nextStatus(state(), "unpublish")).toEqual({ ok: true, to: "DRAFT", permission: "catalog.publish" });
  });

  test("only drafts publish", () => {
    expect(nextStatus(state(), "publish").ok).toBe(false);
  });
});

describe("sales and availability", () => {
  test("an available coral can be marked sold in store", () => {
    expect(nextStatus(state(), "markSoldInStore")).toEqual({ ok: true, to: "SOLD", permission: "livestock.status" });
  });

  test("a coral in a checkout can't be marked sold", () => {
    expect(nextStatus(state({ status: "RESERVED" }), "markSoldInStore")).toEqual({ ok: false, reason: "This coral is in a customer's checkout." });
  });

  test("available or draft corals can be marked unavailable", () => {
    expect(nextStatus(state(), "markUnavailable", { reason: "QUARANTINE" })).toEqual({ ok: true, to: "UNAVAILABLE", permission: "livestock.status" });
    expect(nextStatus(draft(), "markUnavailable", { reason: "HOLD" }).ok).toBe(true);
  });

  test("marking unavailable needs a reason", () => {
    expect(nextStatus(state(), "markUnavailable").ok).toBe(false);
  });

  test("an unavailable coral can be made available again, unless it was lost", () => {
    expect(nextStatus(state({ status: "UNAVAILABLE", unavailableReason: "HOLD" }), "makeAvailable")).toEqual({
      ok: true,
      to: "AVAILABLE",
      permission: "livestock.status",
    });
    expect(nextStatus(state({ status: "UNAVAILABLE", unavailableReason: "LOST" }), "makeAvailable").ok).toBe(false);
  });
});

describe("corals that were never published", () => {
  const neverPublished = (s: Partial<CoralState> = {}) => state({ status: "UNAVAILABLE", unavailableReason: "HOLD", firstPublishedAt: null, ...s });

  test("making a never-published coral available sends it back to draft, not on sale", () => {
    expect(nextStatus(neverPublished(), "makeAvailable")).toEqual({ ok: true, to: "DRAFT", permission: "livestock.status" });
  });

  test("restoring a never-published lost coral sends it back to draft", () => {
    expect(nextStatus(neverPublished({ unavailableReason: "LOST" }), "undoLost")).toEqual({ ok: true, to: "DRAFT", permission: "livestock.undoSale" });
  });
});

describe("undo (Owner only)", () => {
  test("an in-store sale can be undone", () => {
    expect(nextStatus(state({ status: "SOLD", soldChannel: "IN_STORE" }), "undoSale")).toEqual({ ok: true, to: "AVAILABLE", permission: "livestock.undoSale" });
  });

  test("an online sale can't be undone here", () => {
    expect(nextStatus(state({ status: "SOLD", soldChannel: "ONLINE" }), "undoSale")).toEqual({ ok: false, reason: "Online sales can't be undone here." });
  });

  test("a lost coral can be undone", () => {
    expect(nextStatus(state({ status: "UNAVAILABLE", unavailableReason: "LOST" }), "undoLost")).toEqual({
      ok: true,
      to: "AVAILABLE",
      permission: "livestock.undoSale",
    });
  });

  test("undoLost only applies to lost corals", () => {
    expect(nextStatus(state({ status: "UNAVAILABLE", unavailableReason: "HOLD" }), "undoLost").ok).toBe(false);
  });
});

describe("discard", () => {
  test("a never-published draft can be discarded", () => {
    expect(nextStatus(draft(), "discard")).toEqual({ ok: true, to: "DELETED", permission: "catalog.edit" });
  });

  test("a draft that was published before can't be discarded", () => {
    expect(nextStatus(state({ status: "DRAFT" }), "discard")).toEqual({ ok: false, reason: "Only drafts that were never published can be discarded." });
  });
});

describe("reserved corals are locked", () => {
  const all: CoralAction[] = ["publish", "unpublish", "markSoldInStore", "markUnavailable", "makeAvailable", "undoSale", "undoLost", "discard"];
  test.each(all)("%s is refused while reserved", (action) => {
    expect(nextStatus(state({ status: "RESERVED" }), action, { reason: "HOLD" })).toEqual({ ok: false, reason: "This coral is in a customer's checkout." });
  });
});
