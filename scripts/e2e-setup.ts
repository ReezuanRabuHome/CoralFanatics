/**
 * Prepares the TEST database for the admin journeys: empties it, loads the TEST seed (with the shop's
 * real photos on the sample corals and products, made into MEDIA_DIR once and reused) and creates
 * known test users. Refuses unless DATABASE_URL names a database ending in _test, and in production.
 *   DATABASE_URL=$DATABASE_URL_TEST npm run e2e:setup
 *   npm run e2e:setup -- --print-audit   (latest 10 audit rows as JSON)
 *   npm run e2e:setup -- --paid-orders   (adds paid orders for the orders journeys to the prepared database, no reset)
 *
 * Two-factor secrets for the test users are written to .e2e/totp.json (gitignored) for the journeys.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { sgDay } from "@/modules/shared/table-query";
import { auth } from "@/modules/auth/auth";
import { mediaStorage } from "@/modules/media/storage";
import type { Role } from "@/modules/auth/permissions";
import { seed } from "../prisma/seed";
import { isMain } from "./cli-args";
import { isTestDatabaseUrl } from "./test-db-guard";

export const E2E_PASSWORD = "correct-horse-battery-1";
const BASE = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

const USERS: { email: string; name: string; role: Role; twoFactor: boolean }[] = [
  { email: "owner@e2e.test", name: "Test Owner", role: "OWNER", twoFactor: true },
  { email: "dev@e2e.test", name: "Test Developer", role: "DEVELOPER", twoFactor: true },
  { email: "staff@e2e.test", name: "Test Staff", role: "STAFF", twoFactor: false },
  { email: "staff2@e2e.test", name: "Second Staff", role: "STAFF", twoFactor: false },
  { email: "newowner@e2e.test", name: "New Owner", role: "OWNER", twoFactor: false },
  { email: "staff3@e2e.test", name: "Third Staff", role: "STAFF", twoFactor: false },
  { email: "staff4@e2e.test", name: "Fourth Staff", role: "STAFF", twoFactor: false },
  { email: "staff5@e2e.test", name: "Fifth Staff", role: "STAFF", twoFactor: false },
  { email: "locked@e2e.test", name: "Locked Staff", role: "STAFF", twoFactor: false },
];

function assertTestDatabase() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing: never run e2e:setup with NODE_ENV=production.");
  if (!isTestDatabaseUrl(process.env.DATABASE_URL)) throw new Error("Refusing: DATABASE_URL must name a database ending in _test.");
}

async function api(path: string, body: unknown, cookie = "") {
  const res = await auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": "127.0.0.9", cookie },
      body: JSON.stringify(body),
    }),
  );
  const set = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null, cookie: [cookie, set].filter(Boolean).join("; ") };
}

async function totpCode(secret: string) {
  const { createHmac } = await import("node:crypto");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

type Tx = Prisma.TransactionClient;

/** What each journey order holds: corals by count, counted sizes by quantity. */
const PAID_ORDERS = {
  collection: { method: "COLLECTION", corals: 1, sizes: [2], name: "Journey Collector", phone: "+65 9123 4501" },
  delivery: { method: "DELIVERY", corals: 0, sizes: [1], name: "Journey Receiver", phone: "+65 9123 4502" },
  cancel: { method: "COLLECTION", corals: 1, sizes: [1], name: "Journey Canceller", phone: "+65 9123 4503" },
  slip: { method: "DELIVERY", corals: 1, sizes: [3], name: "Journey Packer", phone: "+65 9123 4504" },
  review: { method: "COLLECTION", corals: 0, sizes: [1], name: "Journey Reviewer", phone: "+65 9123 4505", review: "Paid twice: check HitPay" },
} as const satisfies Record<
  string,
  { method: "COLLECTION" | "DELIVERY"; corals: number; sizes: readonly number[]; name: string; phone: string; review?: string }
>;
export type PaidOrderKey = keyof typeof PAID_ORDERS;

/**
 * Paid orders for the orders journeys, written straight to the test database in the state the HitPay webhook leaves
 * a paid order in (Phase 5): CONFIRMED / PAID, a COMPLETED Payment, corals SOLD online with soldOrderItemId, stock
 * taken through CONSUMED reservations with SALE_ONLINE movements, and the history and audit rows. Scheduled for
 * today in Singapore. The fake HitPay isn't involved. Refuses unless DATABASE_URL names a _test database.
 */
export async function createPaidOrders(now = new Date()): Promise<Record<PaidOrderKey, string>> {
  assertTestDatabase();
  const corals = await prisma.specimen.findMany({
    where: { status: "AVAILABLE", product: { status: "PUBLISHED" } },
    orderBy: { code: "asc" },
    include: { product: { select: { id: true, name: true } }, images: { where: { isPrimary: true }, select: { r2KeyBase: true }, take: 1 } },
  });
  const sizes = await prisma.inventoryItem.findMany({
    where: { trackInventory: true, reserved: 0, onHand: { gte: 5 }, variant: { status: "ACTIVE", product: { status: "PUBLISHED", isLivestock: false } } },
    orderBy: { variant: { sku: "asc" } },
    include: { variant: { include: { product: { select: { id: true, name: true } } } } },
  });
  const today = new Date(`${sgDay(now)}T00:00:00Z`);
  const out = {} as Record<PaidOrderKey, string>;
  let nextCoral = 0;
  let nextSize = 0;
  for (const [key, spec] of Object.entries(PAID_ORDERS) as [PaidOrderKey, (typeof PAID_ORDERS)[PaidOrderKey]][]) {
    const myCorals = corals.slice(nextCoral, nextCoral + spec.corals);
    nextCoral += spec.corals;
    const mySizes = spec.sizes.map((qty) => ({ item: sizes[nextSize++ % sizes.length]!, qty }));
    if (myCorals.length < spec.corals || !mySizes.every((s) => s.item)) throw new Error("Not enough corals or stock in the TEST seed for the journey orders.");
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
  const fee = delivery ? 1500 : 0;
  const review = "review" in spec ? spec.review : null;
  const order = await tx.order.create({
    data: {
      number,
      customerId: customer.id,
      contactEmail: email,
      contactName: spec.name,
      contactPhone: spec.phone,
      status: "CONFIRMED",
      paymentStatus: "PAID",
      fulfilmentMethod: spec.method,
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
    const after = await tx.inventoryItem.update({ where: { id: item.id }, data: { onHand: { decrement: qty } } });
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

export async function main(argv: string[]): Promise<number> {
  assertTestDatabase();
  if (argv.includes("--print-audit")) {
    console.log(JSON.stringify(await prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 10 }), null, 2));
    return 0;
  }
  if (argv.includes("--paid-orders")) {
    // One line the journeys read: the order numbers by what each order is for.
    console.log(`PAID_ORDERS ${JSON.stringify(await createPaidOrders())}`);
    return 0;
  }
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'OrderSequence', 'SpecimenSequence')`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  // Codes issued in earlier runs (e.g. FSH for the first unique fish) are spent again from a fresh start.
  await prisma.$executeRawUnsafe(`DELETE FROM "SpecimenSequence" WHERE "prefix" NOT IN ('SPS', 'LPS', 'SFT')`);
  await mediaStorage().delete("uploads"); // photos from earlier runs
  await seed(prisma, { forceTestData: true });

  const ctx = await auth.$context;
  const secrets: Record<string, string> = {};
  for (const u of USERS) {
    const user = await prisma.user.create({ data: { email: u.email, name: u.name, role: u.role, emailVerified: true } });
    await prisma.account.create({ data: { userId: user.id, accountId: user.id, providerId: "credential", password: await ctx.password.hash(E2E_PASSWORD) } });
    if (!u.twoFactor) continue;
    const signedIn = await api("/sign-in/email", { email: u.email, password: E2E_PASSWORD });
    const enabled = await api("/two-factor/enable", { password: E2E_PASSWORD }, signedIn.cookie);
    const secret = new URL(String(enabled.json?.totpURI)).searchParams.get("secret")!;
    const verified = await api("/two-factor/verify-totp", { code: await totpCode(secret) }, enabled.cookie);
    if (verified.status !== 200) throw new Error(`two-factor setup failed for ${u.email}`);
    secrets[u.email] = secret;
  }
  await prisma.session.deleteMany();
  await prisma.loginFailure.deleteMany();
  await prisma.rateLimit.deleteMany();
  mkdirSync(".e2e", { recursive: true });
  writeFileSync(".e2e/totp.json", JSON.stringify({ password: E2E_PASSWORD, secrets }, null, 2));
  const photos = await prisma.productImage.count();
  console.log(`E2E database ready: ${USERS.length} test users, TEST seed loaded with ${photos} shop photos.`);
  return 0;
}

if (isMain("scripts/e2e-setup.ts"))
  main(process.argv.slice(2))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      return 1;
    })
    .then((code) => prisma.$disconnect().then(() => process.exit(code)));
