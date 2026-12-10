import { describe, expect, test } from "vitest";
import {
  brandDeleteBlock,
  categoryDeleteBlock,
  coralDeleteBlock,
  GROUP_KEPT,
  HELD,
  LAST_SIZE,
  LOST_KEPT,
  NO_DELETE,
  ordered,
  productDeleteBlock,
  sizeDeleteBlock,
  SOLD_KEPT,
  speciesDeleteBlock,
} from "@/modules/catalog/delete-rules";

describe("delete rules", () => {
  test("the shared words", () => {
    expect(NO_DELETE).toBe("You don't have permission to delete.");
    expect(GROUP_KEPT).toBe("The four groups can't be deleted. Rename or hide it instead.");
    expect(HELD).toBe("Held in a checkout right now, so it can't be deleted.");
    expect(LAST_SIZE).toBe("A product needs at least one size. Delete the product instead.");
    expect(SOLD_KEPT).toBe("Sold in store, so it stays as the record of the sale.");
    expect(ordered(1)).toBe("In 1 order, so it can only be archived.");
    expect(ordered(3)).toBe("In 3 orders, so it can only be archived.");
  });

  test("categoryDeleteBlock", () => {
    expect(categoryDeleteBlock({ isGroup: true, childCount: 0, productCount: 0 })).toBe(GROUP_KEPT);
    expect(categoryDeleteBlock({ isGroup: true, childCount: 2, productCount: 5 })).toBe(GROUP_KEPT);
    expect(categoryDeleteBlock({ isGroup: false, childCount: 1, productCount: 2 })).toBe("Move or delete its 3 items first.");
    expect(categoryDeleteBlock({ isGroup: false, childCount: 0, productCount: 1 })).toBe("Move or delete its 1 item first.");
    expect(categoryDeleteBlock({ isGroup: false, childCount: 0, productCount: 0 })).toBeNull();
  });

  test("brandDeleteBlock", () => {
    expect(brandDeleteBlock({ productCount: 1 })).toBe("Used by 1 product.");
    expect(brandDeleteBlock({ productCount: 4 })).toBe("Used by 4 products.");
    expect(brandDeleteBlock({ productCount: 0 })).toBeNull();
  });

  test("speciesDeleteBlock", () => {
    expect(speciesDeleteBlock({ coralCount: 2, orderCount: 0 })).toBe("Delete or move its 2 corals first.");
    expect(speciesDeleteBlock({ coralCount: 1, orderCount: 5 })).toBe("Delete or move its 1 coral first.");
    expect(speciesDeleteBlock({ coralCount: 0, orderCount: 2 })).toBe("In 2 orders, so it can only be archived.");
    expect(speciesDeleteBlock({ coralCount: 0, orderCount: 0 })).toBeNull();
  });

  test("productDeleteBlock", () => {
    expect(productDeleteBlock({ orderCount: 1, held: true })).toBe("In 1 order, so it can only be archived.");
    expect(productDeleteBlock({ orderCount: 0, held: true })).toBe("Held in a checkout right now, so it can't be deleted.");
    expect(productDeleteBlock({ orderCount: 0, held: false })).toBeNull();
  });

  test("sizeDeleteBlock", () => {
    expect(sizeDeleteBlock({ orderCount: 2, held: true, lastSize: true })).toBe("In 2 orders, so it can only be archived.");
    expect(sizeDeleteBlock({ orderCount: 0, held: true, lastSize: true })).toBe("Held in a checkout right now, so it can't be deleted.");
    expect(sizeDeleteBlock({ orderCount: 0, held: false, lastSize: true })).toBe("A product needs at least one size. Delete the product instead.");
    expect(sizeDeleteBlock({ orderCount: 0, held: false, lastSize: false })).toBeNull();
  });

  test("coralDeleteBlock", () => {
    const c = { orderCount: 0, status: "AVAILABLE", reservedOrderId: null, unavailableReason: null };
    expect(coralDeleteBlock({ ...c, orderCount: 1, status: "RESERVED" })).toBe(HELD);
    expect(coralDeleteBlock({ ...c, reservedOrderId: "o1" })).toBe("Held in a checkout right now, so it can't be deleted.");
    expect(coralDeleteBlock({ ...c, orderCount: 1, status: "SOLD" })).toBe("In an order, so it can't be deleted. Use its statuses instead.");
    expect(coralDeleteBlock({ ...c, status: "SOLD" })).toBe("Sold in store, so it stays as the record of the sale.");
    expect(coralDeleteBlock(c)).toBeNull();
  });

  test("a lost coral stays as the record of the loss; other unavailable reasons may go", () => {
    const c = { orderCount: 0, status: "UNAVAILABLE", reservedOrderId: null };
    expect(coralDeleteBlock({ ...c, unavailableReason: "LOST" })).toBe(LOST_KEPT);
    expect(LOST_KEPT).toBe("Marked lost, so it stays as the record of the loss.");
    expect(coralDeleteBlock({ ...c, unavailableReason: "QUARANTINE" })).toBeNull();
  });
});
