/**
 * Paid orders for the orders journeys (tests/e2e/orders-journeys.cjs), made by `npm run e2e:setup -- --paid-orders`
 * on top of a prepared TEST database. Refuses unless DATABASE_URL names a database ending in _test.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { sgDay } from "@/modules/shared/table-query";
import { deliveryFeeFor } from "@/modules/checkout/fees";
import { readStoreDetails } from "@/modules/store-details/read";
import { isTestDatabaseUrl } from "./test-db-guard";

type Tx = Prisma.TransactionClient;

/** What each journey order holds: corals by count, counted sizes by quantity. */
const PAID_ORDERS = {
  // Collected at Yishun while its coral and its size are at Changi Road: the order page and packing slip list both
  // moves (the journey ticks the coral's, and the size's is still on the packing slip).
  collection: {
    method: "COLLECTION",
    corals: 1,
    sizes: [2],
    sizesAt: "changi-road",
    name: "Journey Collector",
    phone: "+65 9123 4501",
    outlet: "yishun",
  },
  delivery: { method: "DELIVERY", corals: 0, sizes: [1], name: "Journey Receiver", phone: "+65 9123 4502" },
  cancel: { method: "COLLECTION", corals: 1, sizes: [1], name: "Journey Canceller", phone: "+65 9123 4503" },
  slip: { method: "DELIVERY", corals: 1, sizes: [3], name: "Journey Packer", phone: "+65 9123 4504" },
  review: { method: "COLLECTION", corals: 0, sizes: [1], name: "Journey Reviewer", phone: "+65 9123 4505", review: "Paid twice: check HitPay" },
  refund: { method: "COLLECTION", corals: 0, sizes: [2], name: "Journey Refunder", phone: "+65 9123 4506" },
  // Already collected: the customer has no open order, so the Owner can anonymise them (customers journey).
  leaver: { method: "COLLECTION", corals: 0, sizes: [1], name: "Journey Leaver", phone: "+65 9123 4507", collected: true },
} as const satisfies Record<
  string,
  {
    method: "COLLECTION" | "DELIVERY";
    corals: number;
    sizes: readonly number[];
    name: string;
    phone: string;
    review?: string;
    collected?: boolean;
    /** Where a collection is collected (an outlet slug); Changi Road when left out. */
    outlet?: "changi-road" | "yishun";
    /** Take the sizes from stock at this outlet only (an outlet slug); any outlet when left out. */
    sizesAt?: "changi-road" | "yishun";
  }
>;
export type PaidOrderKey = keyof typeof PAID_ORDERS;

/**
 * Paid orders for the orders journeys, written straight to the test database in the state the HitPay webhook leaves
 * a paid order in (Phase 5): CONFIRMED / PAID, a COMPLETED Payment, corals SOLD online with soldOrderItemId, stock
 * taken through CONSUMED reservations with SALE_ONLINE movements, and the history and audit rows. Scheduled for
 * today in Singapore. The fake HitPay isn't involved. Refuses unless DATABASE_URL names a _test database.
 */
export async function createPaidOrders(now = new Date()): Promise<Record<PaidOrderKey, string>> {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing: never make journey orders with NODE_ENV=production.");
  if (!isTestDatabaseUrl(process.env.DATABASE_URL)) throw new Error("Refusing: DATABASE_URL must name a database ending in _test.");
  const corals = await prisma.specimen.findMany({
    where: { status: "AVAILABLE", product: { status: "PUBLISHED" } },
    orderBy: { code: "asc" },
    include: { product: { select: { id: true, name: true } }, images: { where: { isPrimary: true }, select: { r2KeyBase: true }, take: 1 } },
  });
  const sizes = await prisma.inventoryItem.findMany({
    where: { trackInventory: true, reserved: 0, onHand: { gt: 0 }, variant: { status: "ACTIVE", product: { status: "PUBLISHED", isLivestock: false } } },
    // A size has a row per outlet with the same SKU: the outlet breaks the tie, so each run picks the same rows.
    orderBy: [{ variant: { sku: "asc" } }, { outlet: { sortOrder: "asc" } }, { id: "asc" }],
    include: { variant: { include: { product: { select: { id: true, name: true } } } }, outlet: { select: { slug: true } } },
  });
  const today = new Date(`${sgDay(now)}T00:00:00Z`);
  const out = {} as Record<PaidOrderKey, string>;
  let nextCoral = 0;
  const used = new Set<number>();
  for (const [key, spec] of Object.entries(PAID_ORDERS) as [PaidOrderKey, (typeof PAID_ORDERS)[PaidOrderKey]][]) {
    const myCorals = corals.slice(nextCoral, nextCoral + spec.corals);
    nextCoral += spec.corals;
    // Each order line takes its own stock row (never one reused across orders): the next unused size with enough on
    // hand for the line's quantity. Too few such sizes is a clear error, not a negative stock count.
    const mySizes = spec.sizes.map((qty) => {
      const at = "sizesAt" in spec ? spec.sizesAt : undefined;
      const i = sizes.findIndex((z, n) => !used.has(n) && z.onHand >= qty && (!at || z.outlet.slug === at));
      if (i < 0) throw new Error(`The TEST seed has no unused counted size with ${qty} on hand${at ? ` at ${at}` : ""} left for the "${key}" journey order.`);
      used.add(i);
      return { item: sizes[i]!, qty };
    });
    if (myCorals.length < spec.corals)
      throw new Error(
        `The TEST seed has ${corals.length} corals on sale; the journey orders need ${Object.values(PAID_ORDERS).reduce((n, o) => n + o.corals, 0)}.`,
      );
    out[key] = await prisma.$transaction((tx) => paidOrder(tx, key, spec, myCorals, mySizes, today, now));
  }
  return out;
}

async function paidOrder(
  tx: Tx,
  key: PaidOrderKey,
  spec: (typeof PAID_ORDERS)[PaidOrderKey],
  corals: { id: string; code: string; priceCents: number; product: { id: string; name: string }; images: { r2KeyBase: string }[] }[],
  sizes: { item: { id: string; variant: { id: string; name: string; sku: string; priceCents: number; product: { id: string; name: string } } }; qty: number }[],
  today: Date,
  now: Date,
): Promise<string> {
  const [seq] = await tx.$queryRaw<{ n: number }[]>`UPDATE "OrderSequence" SET "nextValue" = "nextValue" + 1 WHERE id = 1 RETURNING "nextValue" - 1 AS n`;
  const number = `CF-${seq!.n}`;
  const email = `journey-${key}@e2e.test`;
  const customer = await tx.customer.upsert({ where: { email }, update: {}, create: { email, name: spec.name, phone: spec.phone } });
  const delivery = spec.method === "DELIVERY";
  const subtotal = corals.reduce((n, c) => n + c.priceCents, 0) + sizes.reduce((n, s) => n + s.qty * s.item.variant.priceCents, 0);
  const fee = deliveryFeeFor(spec.method, subtotal, (await readStoreDetails(tx)).deliveryFee);
  const review = "review" in spec ? spec.review : null;
  const collected = "collected" in spec && spec.collected;
  const order = await tx.order.create({
    data: {
      number,
      customerId: customer.id,
      contactEmail: email,
      contactName: spec.name,
      contactPhone: spec.phone,
      status: collected ? "COMPLETED" : "CONFIRMED",
      paymentStatus: "PAID",
      fulfilmentStatus: collected ? "COLLECTED" : "UNFULFILLED",
      fulfilmentMethod: spec.method,
      collectionOutletId: delivery
        ? null
        : (await tx.outlet.findUniqueOrThrow({ where: { slug: ("outlet" in spec && spec.outlet) || "changi-road" }, select: { id: true } })).id,
      scheduledDate: today,
      scheduledWindow: "12:00 – 16:00",
      ...(delivery
        ? {
            deliveryRecipient: spec.name,
            deliveryPhone: spec.phone,
            deliveryPostalCode: "018956",
            deliveryStreet: "10 Bayfront Avenue",
            deliveryUnit: "#12-34",
          }
        : {}),
      subtotalCents: subtotal,
      deliveryFeeCents: fee,
      totalCents: subtotal + fee,
      containsLivestock: corals.length > 0,
      termsAcceptedAt: corals.length > 0 ? now : null,
      reservationExpiresAt: now,
      needsReview: !!review,
      reviewReason: review,
    },
  });
  for (const c of corals) {
    const line = await tx.orderItem.create({
      data: {
        orderId: order.id,
        productId: c.product.id,
        specimenId: c.id,
        productName: c.product.name,
        specimenCode: c.code,
        imageKey: c.images[0]?.r2KeyBase ?? null,
        isLivestock: true,
        unitPriceCents: c.priceCents,
        quantity: 1,
        lineTotalCents: c.priceCents,
      },
    });
    const sold = await tx.specimen.updateMany({
      where: { id: c.id, status: "AVAILABLE" },
      data: { status: "SOLD", soldChannel: "ONLINE", soldAt: now, soldPriceCents: c.priceCents, soldOrderItemId: line.id },
    });
    if (sold.count !== 1) throw new Error(`${c.code} changed while the journey orders were made`);
    await tx.inventoryMovement.create({
      data: {
        specimenId: c.id,
        type: "SALE_ONLINE",
        quantityDelta: 0,
        fromStatus: "AVAILABLE",
        toStatus: "SOLD",
        amountCents: c.priceCents,
        orderId: order.id,
        reference: number,
        reason: `Sold online, order ${number}`,
      },
    });
  }
  for (const { item, qty } of sizes) {
    const v = item.variant;
    await tx.orderItem.create({
      data: {
        orderId: order.id,
        productId: v.product.id,
        variantId: v.id,
        productName: v.product.name,
        variantName: v.name,
        sku: v.sku,
        unitPriceCents: v.priceCents,
        quantity: qty,
        lineTotalCents: v.priceCents * qty,
      },
    });
    await tx.stockReservation.create({
      data: { orderId: order.id, inventoryItemId: item.id, quantity: qty, status: "CONSUMED", expiresAt: now, resolvedAt: now },
    });
    const taken = await tx.inventoryItem.updateMany({ where: { id: item.id, onHand: { gte: qty } }, data: { onHand: { decrement: qty } } });
    if (taken.count !== 1) throw new Error(`${v.sku} no longer has ${qty} on hand for the "${key}" journey order.`);
    const after = await tx.inventoryItem.findUniqueOrThrow({ where: { id: item.id }, select: { onHand: true } });
    await tx.inventoryMovement.create({
      data: {
        inventoryItemId: item.id,
        type: "SALE_ONLINE",
        quantityDelta: -qty,
        onHandAfter: after.onHand,
        amountCents: v.priceCents * qty,
        orderId: order.id,
        reference: number,
        reason: `Sold online, order ${number}`,
      },
    });
  }
  await tx.payment.create({
    data: {
      orderId: order.id,
      providerPaymentRequestId: `e2e-request-${number}`,
      providerPaymentId: `e2e-payment-${number}`,
      amountCents: subtotal + fee,
      status: "COMPLETED",
      method: "paynow_online",
      paidAt: now,
    },
  });
  await tx.orderStatusHistory.createMany({
    data: [
      {
        orderId: order.id,
        field: "ORDER",
        toValue: "PENDING_PAYMENT",
        actorType: "CUSTOMER",
        note: "Order placed",
        createdAt: new Date(now.getTime() - 60_000),
      },
      {
        orderId: order.id,
        field: "ORDER",
        fromValue: "PENDING_PAYMENT",
        toValue: "CONFIRMED",
        actorType: "WEBHOOK",
        note: review ?? "Payment received",
        createdAt: now,
      },
      { orderId: order.id, field: "PAYMENT", fromValue: "PENDING", toValue: "PAID", actorType: "WEBHOOK", note: "Paid through HitPay", createdAt: now },
      ...(collected
        ? [
            { orderId: order.id, field: "FULFILMENT" as const, fromValue: "UNFULFILLED", toValue: "COLLECTED", actorType: "SYSTEM" as const, createdAt: now },
            { orderId: order.id, field: "ORDER" as const, fromValue: "CONFIRMED", toValue: "COMPLETED", actorType: "SYSTEM" as const, createdAt: now },
          ]
        : []),
    ],
  });
  await tx.auditLog.create({
    data: {
      actorType: "WEBHOOK",
      action: "order.paid",
      entityType: "order",
      entityId: order.id,
      after: { number, totalCents: subtotal + fee, ...(review ? { review } : {}) },
    },
  });
  return number;
}
