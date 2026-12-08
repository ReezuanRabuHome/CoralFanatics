import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { db, resetData, CHANGI_ROAD } from "./helpers";

/** Minimal catalogue + customer + order to attach rows to. */
async function fixtures() {
  const category = await db.category.create({ data: { name: "Test", slug: "test" } });
  const product = await db.product.create({
    data: { categoryId: category.id, name: "Salt", slug: "salt", inventoryModel: "QUANTITY", status: "PUBLISHED" },
  });
  const variant = await db.productVariant.create({ data: { productId: product.id, name: "22 kg", sku: "salt-22", priceCents: 9000 } });
  const item = await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: variant.id, onHand: 2 } });
  const species = await db.product.create({
    data: { categoryId: category.id, name: "Acropora", slug: "acropora", inventoryModel: "SPECIMEN", isLivestock: true },
  });
  const customer = await db.customer.create({ data: { email: "c@example.test", name: "C" } });
  const order = await db.order.create({
    data: {
      number: "CF-90001",
      customerId: customer.id,
      contactEmail: customer.email,
      contactName: "C",
      fulfilmentMethod: "COLLECTION",
      subtotalCents: 0,
      totalCents: 0,
    },
  });
  const cart = await db.cart.create({ data: { token: "t1", expiresAt: new Date(Date.now() + 86_400_000) } });
  return { category, product, variant, item, species, customer, order, cart };
}

const specimen = (productId: string, code: string, extra: Record<string, unknown> = {}) =>
  db.specimen.create({ data: { outletId: CHANGI_ROAD, productId, code, priceCents: 5000, status: "AVAILABLE", ...extra } });

let f: Awaited<ReturnType<typeof fixtures>>;

beforeEach(async () => {
  await resetData();
  f = await fixtures();
});
afterAll(() => db.$disconnect());

describe("stock", () => {
  test("inventory onHand cannot go negative", async () => {
    await expect(db.inventoryItem.update({ where: { id: f.item.id }, data: { onHand: -1 } })).rejects.toThrow();
  });

  test("inventory cannot reserve more than on hand", async () => {
    await expect(db.inventoryItem.update({ where: { id: f.item.id }, data: { onHand: 2, reserved: 3 } })).rejects.toThrow();
  });

  test("reserving up to on hand is allowed", async () => {
    await expect(db.inventoryItem.update({ where: { id: f.item.id }, data: { reserved: 2 } })).resolves.toBeTruthy();
  });
});

describe("exactly one target", () => {
  test("cart item needs exactly one target", async () => {
    const s = await specimen(f.species.id, "CF-SPS-0001");
    await expect(db.cartItem.create({ data: { cartId: f.cart.id } })).rejects.toThrow();
    await expect(db.cartItem.create({ data: { cartId: f.cart.id, variantId: f.variant.id, specimenId: s.id } })).rejects.toThrow();
    await expect(db.cartItem.create({ data: { cartId: f.cart.id, variantId: f.variant.id } })).resolves.toBeTruthy();
  });

  test("order item needs exactly one target", async () => {
    const base = { orderId: f.order.id, productId: f.product.id, productName: "Salt", unitPriceCents: 9000, quantity: 1, lineTotalCents: 9000 };
    const s = await specimen(f.species.id, "CF-SPS-0001");
    await expect(db.orderItem.create({ data: base })).rejects.toThrow();
    await expect(db.orderItem.create({ data: { ...base, variantId: f.variant.id, specimenId: s.id } })).rejects.toThrow();
    await expect(db.orderItem.create({ data: { ...base, variantId: f.variant.id } })).resolves.toBeTruthy();
  });

  test("product image needs exactly one owner", async () => {
    const s = await specimen(f.species.id, "CF-SPS-0001");
    const base = { r2KeyBase: "k", width: 1, height: 1, altText: "a" };
    await expect(db.productImage.create({ data: base })).rejects.toThrow();
    await expect(db.productImage.create({ data: { ...base, productId: f.species.id, specimenId: s.id } })).rejects.toThrow();
    await expect(db.productImage.create({ data: { ...base, specimenId: s.id } })).resolves.toBeTruthy();
  });

  test("inventory movement needs exactly one subject", async () => {
    await expect(db.inventoryMovement.create({ data: { type: "ADJUSTMENT", quantityDelta: 1 } })).rejects.toThrow();
    await expect(db.inventoryMovement.create({ data: { type: "ADJUSTMENT", quantityDelta: 1, inventoryItemId: f.item.id } })).resolves.toBeTruthy();
  });
});

describe("money", () => {
  const line = () => ({ orderId: f.order.id, productId: f.product.id, variantId: f.variant.id, productName: "Salt", lineTotalCents: 0 });

  test("order item price cannot be negative", async () => {
    await expect(db.orderItem.create({ data: { ...line(), unitPriceCents: -1, quantity: 1 } })).rejects.toThrow();
  });

  test("order item quantity must be positive", async () => {
    await expect(db.orderItem.create({ data: { ...line(), unitPriceCents: 100, quantity: 0 } })).rejects.toThrow();
  });

  test("specimen and variant prices cannot be negative", async () => {
    await expect(specimen(f.species.id, "CF-SPS-0001", { priceCents: -1 })).rejects.toThrow();
    await expect(db.productVariant.update({ where: { id: f.variant.id }, data: { priceCents: -1 } })).rejects.toThrow();
  });
});

describe("specimens", () => {
  test("a specimen cannot be sold twice", async () => {
    await specimen(f.species.id, "CF-SPS-0001", { status: "SOLD", soldOrderItemId: "item-1" });
    await expect(specimen(f.species.id, "CF-SPS-0002", { status: "SOLD", soldOrderItemId: "item-1" })).rejects.toThrow();
  });

  test("RESERVED requires a reserving order", async () => {
    await expect(specimen(f.species.id, "CF-SPS-0001", { status: "RESERVED" })).rejects.toThrow();
    await expect(specimen(f.species.id, "CF-SPS-0002", { status: "RESERVED", reservedOrderId: f.order.id })).resolves.toBeTruthy();
  });

  test("a reserving order requires RESERVED", async () => {
    await expect(specimen(f.species.id, "CF-SPS-0001", { status: "AVAILABLE", reservedOrderId: f.order.id })).rejects.toThrow();
  });

  test("sold price cannot be negative", async () => {
    await expect(specimen(f.species.id, "CF-SPS-0001", { status: "SOLD", soldPriceCents: -1 })).rejects.toThrow(/Specimen_sold_price/);
  });

  test("specimen codes are unique", async () => {
    await specimen(f.species.id, "CF-SPS-0001");
    await expect(specimen(f.species.id, "CF-SPS-0001")).rejects.toThrow();
  });
});

describe("categories", () => {
  test("category ID codes are unique", async () => {
    await db.category.update({ where: { id: f.category.id }, data: { specimenCode: "ZZZ" } });
    await expect(db.category.create({ data: { name: "Other", slug: "other", specimenCode: "ZZZ" } })).rejects.toThrow();
  });
});

describe("orders and sequences", () => {
  test("order numbers are unique", async () => {
    await expect(
      db.order.create({
        data: {
          number: "CF-90001",
          customerId: f.customer.id,
          contactEmail: "x",
          contactName: "x",
          fulfilmentMethod: "COLLECTION",
          subtotalCents: 0,
          totalCents: 0,
        },
      }),
    ).rejects.toThrow();
  });

  test("sequences start at 10001 and 1", async () => {
    expect((await db.orderSequence.findUniqueOrThrow({ where: { id: 1 } })).nextValue).toBe(10001);
    const seq = await db.specimenSequence.findMany({ orderBy: { prefix: "asc" } });
    expect(seq.map((s) => [s.prefix, s.nextValue])).toEqual([
      ["LPS", 1],
      ["SFT", 1],
      ["SPS", 1],
    ]);
  });
});

describe("stock history", () => {
  const move = (extra: Record<string, unknown>) => db.inventoryMovement.create({ data: { type: "ADJUSTMENT", quantityDelta: 1, ...extra } });

  test("stock history can't be edited", async () => {
    const m = await move({ inventoryItemId: f.item.id });
    await expect(db.inventoryMovement.update({ where: { id: m.id }, data: { reason: "changed" } })).rejects.toThrow(/append-only/);
  });

  test("counted-stock history can't be deleted", async () => {
    const m = await move({ inventoryItemId: f.item.id });
    await expect(db.inventoryMovement.delete({ where: { id: m.id } })).rejects.toThrow(/append-only/);
  });

  test("a never-published coral draft's own movements can still be removed", async () => {
    const s = await specimen(f.species.id, "CF-SPS-0001");
    await move({ specimenId: s.id });
    await expect(db.inventoryMovement.deleteMany({ where: { specimenId: s.id, inventoryItemId: null } })).resolves.toBeTruthy();
    expect(await db.inventoryMovement.count({ where: { specimenId: s.id } })).toBe(0);
  });
});

describe("counted-product checks", () => {
  test("thresholds and compare-at prices aren't negative", async () => {
    await expect(db.inventoryItem.update({ where: { id: f.item.id }, data: { lowStockThreshold: -1 } })).rejects.toThrow(/InventoryItem_threshold/);
    await expect(db.productVariant.update({ where: { id: f.variant.id }, data: { compareAtPriceCents: -1 } })).rejects.toThrow(/ProductVariant_compare_at/);
  });
});

describe("memberships (memberships design)", () => {
  const insert = (cols: Record<string, string>) =>
    db.$executeRawUnsafe(
      `INSERT INTO "Membership" ("id", "updatedAt", ${Object.keys(cols)
        .map((k) => `"${k}"`)
        .join(", ")}) VALUES ('m-${Math.random().toString(36).slice(2)}', now(), ${Object.values(cols).join(", ")})`,
    );
  const good = { code: "'TAN88'", ratePercent: "10", startsOn: "'2026-12-08'", endsOn: "'2027-12-07'" };

  test("memberships: code format, rate 1 to 50, end on or after start, covers all-or-sections, removed details are empty", async () => {
    await insert(good);
    await expect(insert({ ...good, code: "'tan99'" })).rejects.toThrow(/Membership_code_format/);
    await expect(insert({ ...good, code: "'AB1'" })).rejects.toThrow(/Membership_code_format/);
    await expect(insert({ ...good, code: "'TAN 99'" })).rejects.toThrow(/Membership_code_format/);
    await expect(insert({ ...good, code: "'TAN00'", ratePercent: "0" })).rejects.toThrow(/Membership_rate/);
    await expect(insert({ ...good, code: "'TAN00'", ratePercent: "51" })).rejects.toThrow(/Membership_rate/);
    await expect(insert({ ...good, code: "'TAN00'", endsOn: "'2026-12-07'" })).rejects.toThrow(/Membership_dates/);
    await insert({ ...good, code: "'ONEDAY'", endsOn: "'2026-12-08'" });
    await expect(insert({ ...good, code: "'TAN00'", coversAll: "true", coverSectionIds: "ARRAY['s1']" })).rejects.toThrow(/Membership_covers/);
    await expect(insert({ ...good, code: "'TAN00'", coversAll: "false", coverSectionIds: "ARRAY[]::text[]" })).rejects.toThrow(/Membership_covers/);
    await expect(insert({ ...good, code: "'TAN00'", coverSectionIds: "NULL" })).rejects.toThrow(/Membership_covers/);
    await insert({ ...good, code: "'EQUIP1'", coversAll: "false", coverSectionIds: "ARRAY['s1']" });
    await expect(insert({ ...good, code: "'TAN00'", detailsRemovedAt: "now()", name: "'Tan'" })).rejects.toThrow(/Membership_details_removed/);
    await expect(insert({ ...good, code: "'TAN00'", detailsRemovedAt: "now()", note: "'n'" })).rejects.toThrow(/Membership_details_removed/);
    await insert({ ...good, code: "'GONE01'", detailsRemovedAt: "now()" });
    await expect(insert(good)).rejects.toThrow(/Membership_code_key/);

    const m = await db.membership.findUniqueOrThrow({ where: { code: "TAN88" } });
    await db.membershipCode.create({ data: { code: "TAN88", membershipId: m.id } });
    await expect(db.$executeRawUnsafe(`INSERT INTO "MembershipCode" ("code", "membershipId") VALUES ('tan88x', '${m.id}')`)).rejects.toThrow(
      /MembershipCode_format/,
    );
    await expect(db.membershipCode.create({ data: { code: "TAN88", membershipId: m.id } })).rejects.toThrow();
  });

  test("an order's member snapshot is all or nothing and its discount stays within the subtotal", async () => {
    const m = await db.membership.create({
      data: { code: "TAN88", ratePercent: 10, startsOn: new Date("2026-12-08T00:00:00Z"), endsOn: new Date("2027-12-07T00:00:00Z") },
    });
    const set = (sql: string) => db.$executeRawUnsafe(`UPDATE "Order" SET ${sql} WHERE "id" = '${f.order.id}'`);
    await expect(set(`"membershipId" = '${m.id}'`)).rejects.toThrow(/Order_member_snapshot/);
    await expect(set(`"membershipId" = '${m.id}', "memberCode" = 'TAN88', "memberRatePercent" = 10`)).rejects.toThrow(/Order_member_snapshot/);
    await expect(set(`"memberCode" = 'TAN88'`)).rejects.toThrow(/Order_member_snapshot/);
    await set(
      `"subtotalCents" = 1000, "totalCents" = 900, "discountCents" = 100, "membershipId" = '${m.id}', "memberCode" = 'TAN88', "memberRatePercent" = 10, "memberCovers" = '{"all": true}'`,
    );
    await expect(set(`"discountCents" = -1`)).rejects.toThrow(/Order_discount/);
    await expect(set(`"discountCents" = 1001`)).rejects.toThrow(/Order_discount/);
    await set(`"discountCents" = 1000`);
    // An order keeps its membership: the membership can't be deleted under it.
    await expect(db.membership.delete({ where: { id: m.id } })).rejects.toThrow();
  });
});
