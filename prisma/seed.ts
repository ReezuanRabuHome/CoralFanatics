/**
 * TEST data seed: mirrors src/data/sample.ts so the storefront can switch to the database in Phase 4
 * with nothing visibly changing. Every record is test data (Setting seed.testData = true, customers at
 * @example.test with "[TEST]" notes). Idempotent: upserts on natural keys.
 *
 *   npm run db:seed                      (refuses when NODE_ENV=production)
 *   npm run db:seed -- --force-test-data (only if you really mean it)
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import type { FulfilmentStatus, OrderStatus, PaymentStatus } from "../src/generated/prisma/enums";
import { products, sampleOrders, specimens, type CoralType, type Product as SampleProduct } from "../src/data/sample";

const DAY = 86_400_000;
const RESERVED_HOLDS: Record<string, { number: string; customer: string }> = {
  "CF-SPS-0139": { number: "CF-10043", customer: "Sample Customer A" },
  "CF-LPS-0084": { number: "CF-10044", customer: "Sample Customer B" },
};
const FAR_FUTURE = new Date("2099-12-31T00:00:00Z");

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const customerEmail = (name: string) => `sample-${name.slice(-1).toLowerCase()}@example.test`;

/** "26 Nov 2026, 14:22" (Singapore time) → Date. */
const parseSampleDate = (s: string) => {
  const m = s.match(/^(\d+) (\w{3}) (\d{4}), (\d\d):(\d\d)$/)!;
  return new Date(`${m[1]} ${m[2]} ${m[3]} ${m[4]}:${m[5]}:00 GMT+0800`);
};
/** "Sat 28 Nov" → 2026-11-28, "—" → null. */
const parseScheduled = (s: string) => {
  const m = s.match(/(\d+) (\w{3})$/);
  return m ? new Date(`${m[1]} ${m[2]} 2026 00:00:00 GMT+0000`) : null;
};

const orderStatusFor: Record<string, OrderStatus> = { PAID: "CONFIRMED", PENDING: "PENDING_PAYMENT", EXPIRED: "EXPIRED" };

export async function seed(prisma: PrismaClient, opts: { forceTestData?: boolean } = {}): Promise<void> {
  if (process.env.NODE_ENV === "production" && !opts.forceTestData) throw new Error("Refusing to load TEST data in production");

  // ── Categories ──
  async function category(name: string, slug: string, parentId: string | null, isLivestock: boolean, sortOrder = 0, specimenCode?: string) {
    const existing = await prisma.category.findFirst({ where: { parentId, slug } });
    const data = { name, isLivestock, sortOrder, ...(specimenCode ? { specimenCode } : {}) };
    if (existing) return prisma.category.update({ where: { id: existing.id }, data });
    return prisma.category.create({ data: { ...data, slug, parentId } });
  }
  const corals = await category("Corals", "corals", null, true, 1);
  const marine = await category("Marine life", "marine-life", null, true, 2);
  const equipment = await category("Equipment", "equipment", null, false, 3);
  const additives = await category("Additives", "additives", null, false, 4);
  // Coral categories carry the three-letter ID code. Mushrooms are a sub-category of Soft corals (SFT).
  const sps = await category("SPS", "sps", corals.id, true, 0, "SPS");
  const lps = await category("LPS", "lps", corals.id, true, 1, "LPS");
  const sft = await category("Soft corals", "soft-corals", corals.id, true, 2, "SFT");
  const coralCats: Record<CoralType, { id: string }> = { sps, lps, mushrooms: sft };
  // Earlier seeds had Mushrooms directly under Corals with CF-MUS codes: remove those TEST leftovers.
  await prisma.specimen.deleteMany({ where: { code: { startsWith: "CF-MUS-" } } });
  const oldMushrooms = await prisma.category.findFirst({ where: { parentId: corals.id, slug: "mushrooms" } });
  if (oldMushrooms) {
    const oldIds = [oldMushrooms.id, ...(await prisma.category.findMany({ where: { parentId: oldMushrooms.id } })).map((c) => c.id)];
    await prisma.product.updateMany({ where: { categoryId: { in: oldIds } }, data: { categoryId: sft.id } });
    await prisma.category.deleteMany({ where: { parentId: oldMushrooms.id } });
    await prisma.category.delete({ where: { id: oldMushrooms.id } });
  }
  const sectionParent: Record<SampleProduct["section"], { id: string }> = {
    fish: await category("Fish", "fish", marine.id, true, 1),
    invertebrates: await category("Invertebrates", "invertebrates", marine.id, true, 2),
    equipment,
    additives,
  };
  const child = (parent: { id: string }, name: string, livestock: boolean) => category(name, slugify(name), parent.id, livestock);

  // ── Quantity products (fish, inverts, equipment, additives) ──
  for (const p of products) {
    const cat = await child(sectionParent[p.section], p.subCategory, p.isLivestock);
    const brand = p.brand
      ? await prisma.brand.upsert({ where: { slug: slugify(p.brand) }, update: { name: p.brand }, create: { name: p.brand, slug: slugify(p.brand) } })
      : null;
    const data = {
      categoryId: cat.id,
      brandId: brand?.id ?? null,
      name: p.name,
      scientificName: p.scientificName ?? null,
      inventoryModel: "QUANTITY" as const,
      isLivestock: p.isLivestock,
      status: "PUBLISHED" as const,
      descriptionJson: { text: p.description },
      highlights: p.highlights ?? [],
      specs: p.specs ?? p.facts ?? undefined,
      publishedAt: new Date(Date.now() - 7 * DAY),
      firstPublishedAt: new Date(Date.now() - 7 * DAY),
    };
    const product = await prisma.product.upsert({ where: { slug: p.slug }, update: data, create: { ...data, slug: p.slug } });
    for (const [i, v] of p.variants.entries()) {
      const sku = `${p.slug}-${v.id}`;
      const variant = await prisma.productVariant.upsert({
        where: { sku },
        update: { name: v.name, priceCents: v.priceCents, sortOrder: i },
        create: { productId: product.id, sku, name: v.name, priceCents: v.priceCents, sortOrder: i },
      });
      await prisma.inventoryItem.upsert({
        where: { variantId: variant.id },
        update: { onHand: v.stock, reserved: 0, lowStockThreshold: p.lowStockThreshold },
        create: { variantId: variant.id, onHand: v.stock, lowStockThreshold: p.lowStockThreshold },
      });
    }
  }

  // ── Customers ──
  const names = [...new Set(sampleOrders.map((o) => o.customer))].sort();
  const customers = new Map<string, { id: string; email: string; name: string }>();
  for (const name of names) {
    const email = customerEmail(name);
    const c = await prisma.customer.upsert({
      where: { email },
      update: { name, notes: "[TEST] Seeded sample customer" },
      create: { email, name, notes: "[TEST] Seeded sample customer" },
    });
    customers.set(name, c);
  }

  // ── Orders from the sample list, lines drawn deterministically from quantity variants ──
  const variants = await prisma.productVariant.findMany({ orderBy: { sku: "asc" }, include: { product: true } });
  async function upsertOrder(number: string, customerName: string, fields: Record<string, unknown>) {
    const c = customers.get(customerName)!;
    const data = { customerId: c.id, contactEmail: c.email, contactName: c.name, subtotalCents: 0, totalCents: 0, ...fields };
    const order = await prisma.order.upsert({
      where: { number },
      update: data,
      create: { number, fulfilmentMethod: "COLLECTION", ...data },
    });
    await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
    return order;
  }
  async function setTotals(orderId: string) {
    const items = await prisma.orderItem.findMany({ where: { orderId } });
    const total = items.reduce((s, i) => s + i.lineTotalCents, 0);
    await prisma.order.update({
      where: { id: orderId },
      data: { subtotalCents: total, totalCents: total, containsLivestock: items.some((i) => i.isLivestock) },
    });
  }

  for (const [k, o] of [...sampleOrders].reverse().entries()) {
    const order = await upsertOrder(o.number, o.customer, {
      status: orderStatusFor[o.payment],
      paymentStatus: o.payment as PaymentStatus,
      fulfilmentStatus: o.fulfilment as FulfilmentStatus,
      fulfilmentMethod: o.method === "Delivery" ? "DELIVERY" : "COLLECTION",
      scheduledDate: parseScheduled(o.scheduled),
      createdAt: parseSampleDate(o.date),
    });
    for (let n = 0; n < o.items; n++) {
      const v = variants[(k * 3 + n) % variants.length]!;
      await prisma.orderItem.create({
        data: {
          orderId: order.id,
          productId: v.productId,
          variantId: v.id,
          productName: v.product.name,
          variantName: v.name,
          sku: v.sku,
          isLivestock: v.product.isLivestock,
          unitPriceCents: v.priceCents,
          quantity: 1,
          lineTotalCents: v.priceCents,
        },
      });
    }
    await setTotals(order.id);
  }

  // ── Species templates and unique specimens ──
  for (const s of specimens) {
    const cat = await child(coralCats[s.type], s.type === "mushrooms" ? "Mushrooms" : s.subType, true);
    const code = s.code.replace("CF-MUS-", "CF-SFT-");
    const data = {
      categoryId: cat.id,
      name: s.species,
      scientificName: s.scientificName,
      inventoryModel: "SPECIMEN" as const,
      isLivestock: true,
      status: "PUBLISHED" as const,
      careProfile: { lighting: s.lighting, flow: s.flow, placement: s.placement, difficulty: s.care, growth: s.growth },
      colourTags: s.colours,
      publishedAt: new Date(Date.now() - 30 * DAY),
      firstPublishedAt: new Date(Date.now() - 30 * DAY),
    };
    const species = await prisma.product.upsert({ where: { slug: s.speciesSlug }, update: data, create: { ...data, slug: s.speciesSlug } });

    const hold = RESERVED_HOLDS[s.code];
    const order = hold
      ? await upsertOrder(hold.number, hold.customer, {
          status: "PENDING_PAYMENT",
          paymentStatus: "PENDING",
          fulfilmentStatus: "UNFULFILLED",
          reservationExpiresAt: FAR_FUTURE,
        })
      : null;
    const fields = {
      productId: species.id,
      priceCents: s.priceCents,
      status: s.status,
      specimenNotes: s.notes,
      sizeNote: `${s.sizeCm} cm`,
      publishedAt: new Date(Date.now() - s.listedDaysAgo * DAY),
      firstPublishedAt: s.status === "DRAFT" ? null : new Date(Date.now() - s.listedDaysAgo * DAY),
      soldPriceCents: s.status === "SOLD" ? s.priceCents : null,
      reservedOrderId: order?.id ?? null,
      reservedUntil: order ? FAR_FUTURE : null,
      soldChannel: s.status === "SOLD" ? ("IN_STORE" as const) : null,
      soldAt: s.status === "SOLD" ? new Date(Date.now() - s.listedDaysAgo * DAY) : null,
    };
    const row = await prisma.specimen.upsert({ where: { code }, update: fields, create: { code, ...fields } });
    if (order) {
      await prisma.orderItem.create({
        data: {
          orderId: order.id,
          productId: species.id,
          specimenId: row.id,
          productName: s.species,
          specimenCode: code,
          isLivestock: true,
          unitPriceCents: s.priceCents,
          quantity: 1,
          lineTotalCents: s.priceCents,
        },
      });
      await setTotals(order.id);
    }
  }

  // ── Sequences past the highest seeded numbers ──
  const orderNumbers = (await prisma.order.findMany({ select: { number: true } })).map((o) => Number(o.number.slice(3)));
  await prisma.orderSequence.update({ where: { id: 1 }, data: { nextValue: Math.max(10000, ...orderNumbers) + 1 } });
  const maxByPrefix = new Map<string, number>();
  for (const { code } of await prisma.specimen.findMany({ select: { code: true } })) {
    const [, prefix, n] = code.match(/^CF-([A-Z]+)-(\d+)$/)!;
    maxByPrefix.set(prefix!, Math.max(maxByPrefix.get(prefix!) ?? 0, Number(n)));
  }
  for (const [prefix, max] of maxByPrefix) {
    await prisma.specimenSequence.upsert({ where: { prefix }, update: { nextValue: max + 1 }, create: { prefix, nextValue: max + 1 } });
  }

  // ── Settings ──
  const settings: [string, object | boolean][] = [
    ["seed.testData", true],
    ["staffPermissions", { viewRevenue: false, publish: true, changePrices: false }],
  ];
  for (const [key, value] of settings) await prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
}

// CLI entry: npm run db:seed [-- --force-test-data]
if (process.argv[1]?.replace(/\\/g, "/").endsWith("prisma/seed.ts")) {
  try {
    process.loadEnvFile();
  } catch {}
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  seed(prisma, { forceTestData: process.argv.includes("--force-test-data") })
    .then(() => console.log("Seeded TEST data."))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
