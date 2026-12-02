/**
 * TEST data seed, from the TEST data in prisma/seed-data.ts (the Phase 1 sample, so the seeded shop looks
 * as it always has). Every record is test data (Setting seed.testData = true, customers at
 * @example.test with "[TEST]" notes). Idempotent: upserts on natural keys.
 *
 * The shop's real photos (public/photos) go on the sample corals and products that show them, through
 * the normal photo pipeline (src/modules/media/process.ts) into the media folder. Each file is
 * processed once: its sizes are kept under a key that includes a hash of the file, and reused while
 * they are there. Never AI or stock images.
 *
 *   npm run db:seed                      (refuses when NODE_ENV=production)
 *   npm run db:seed -- --force-test-data (only if you really mean it)
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import type { FulfilmentStatus, OrderStatus, PaymentStatus } from "../src/generated/prisma/enums";
import { foundingOutletsSql } from "./founding-outlets";
import { yishunStock, products, sampleOrders, specimens, type CoralType, type Product as SampleProduct } from "./seed-data";
import { limitConcurrency } from "../src/lib/queue";
import { baseCategory } from "../src/modules/catalog/base-catalogue";
import { processPhoto } from "../src/modules/media/process";
import { mediaStorage, type MediaStorage } from "../src/modules/media/storage";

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

/** The sample's livestock "facts" and dry-goods "specs" are both specification rows, stored as the admin stores them. */
const details = (rows: [string, string][] | undefined) => (rows ?? []).map(([label, value]) => ({ label, value }));

type SeedPhoto = { keyBase: string; width: number; height: number; dominantColour: string; blurDataUrl: string };

/** One shop photo (a public/photos path such as "/photos/acropora-lime.jpg"), processed once and shared. */
function seedPhotos(storage: MediaStorage): (src: string) => Promise<SeedPhoto> {
  const made = new Map<string, Promise<SeedPhoto>>();
  const queue = limitConcurrency(3);
  async function make(src: string): Promise<SeedPhoto> {
    const file = await readFile(join("public", src));
    const name = basename(src)
      .replace(/\.[^.]+$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-");
    const keyBase = `seed/${name}-${createHash("sha256").update(file).digest("hex").slice(0, 12)}`;
    const saved = await storage.get(`${keyBase}/photo.json`);
    if (saved) {
      try {
        return JSON.parse(saved.data.toString("utf8")) as SeedPhoto;
      } catch {
        // Unreadable: make the sizes again below.
      }
    }
    const p = await queue(() => processPhoto(file, keyBase, storage));
    const photo = { keyBase, width: p.width, height: p.height, dominantColour: p.dominantColour, blurDataUrl: p.blurDataUrl };
    await storage.put(`${keyBase}/photo.json`, Buffer.from(JSON.stringify(photo)), "application/json");
    return photo;
  }
  return (src) => {
    let p = made.get(src);
    if (!p) made.set(src, (p = make(src)));
    return p;
  };
}

export async function seed(prisma: PrismaClient, opts: { forceTestData?: boolean; storage?: MediaStorage } = {}): Promise<void> {
  if (process.env.NODE_ENV === "production" && !opts.forceTestData) throw new Error("Refusing to load TEST data in production");
  // One clock for the whole run. Items listed on the same day are a millisecond apart, in the sample's
  // order (first is newest), so the shop's newest-first lists keep the approved order.
  const now = Date.now();

  // ── The founding outlets (the outlets migration's own rows; put back after a database was emptied) ──
  await prisma.$executeRawUnsafe(foundingOutletsSql());

  const changiId = (await prisma.outlet.findUniqueOrThrow({ where: { slug: "changi-road" }, select: { id: true } })).id;
  const yishunId = (await prisma.outlet.findUniqueOrThrow({ where: { slug: "yishun" }, select: { id: true } })).id;

  // ── Real shop photos, all made up front (a few at a time) ──
  const photo = seedPhotos(opts.storage ?? mediaStorage());
  await Promise.all([...new Set([...specimens, ...products].flatMap((x) => (x.photo ? [x.photo] : [])))].map(photo));
  /** The item's shop photo, as its main photo; an earlier seed photo that no longer applies is removed. */
  async function attachPhoto(owner: { productId: string } | { specimenId: string }, src: string | undefined, altText: string, isRepresentative = false) {
    const p = src ? await photo(src) : null;
    await prisma.productImage.deleteMany({ where: { ...owner, r2KeyBase: { startsWith: "seed/", ...(p ? { not: p.keyBase } : {}) } } });
    if (!p) return;
    const data = {
      r2KeyBase: p.keyBase,
      width: p.width,
      height: p.height,
      dominantColour: p.dominantColour,
      blurDataUrl: p.blurDataUrl,
      altText,
      isRepresentative,
    };
    const existing = await prisma.productImage.findFirst({ where: { ...owner, r2KeyBase: p.keyBase } });
    if (existing) {
      await prisma.productImage.update({ where: { id: existing.id }, data });
      return;
    }
    const others = await prisma.productImage.count({ where: owner });
    await prisma.productImage.create({ data: { ...owner, ...data, sortOrder: others, isPrimary: others === 0 } });
  }

  // ── Categories ──
  async function category(name: string, slug: string, parentId: string | null, isLivestock: boolean, sortOrder = 0, specimenCode?: string) {
    const existing = await prisma.category.findFirst({ where: { parentId, slug } });
    const data = { name, isLivestock, sortOrder, ...(specimenCode ? { specimenCode } : {}) };
    if (existing) return prisma.category.update({ where: { id: existing.id }, data });
    return prisma.category.create({ data: { ...data, slug, parentId } });
  }
  // The groups and the sub-categories the shop links to come from the base catalogue (npm run catalogue:base), so
  // the TEST shop and a real one have the same tree; TEST runs also put back a changed name or order.
  const base = (parentId: string | null, ...path: string[]) => {
    const c = baseCategory(...path);
    return category(c.name, c.slug, parentId, c.isLivestock, c.sortOrder, c.specimenCode);
  };
  const corals = await base(null, "corals");
  const marine = await base(null, "marine-life");
  const equipment = await base(null, "equipment");
  const additives = await base(null, "additives");
  // Coral categories carry the three-letter ID code. Mushrooms are a sub-category of Soft corals (SFT).
  const sps = await base(corals.id, "corals", "sps");
  const lps = await base(corals.id, "corals", "lps");
  const sft = await base(corals.id, "corals", "soft-corals");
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
    fish: await base(marine.id, "marine-life", "fish"),
    invertebrates: await base(marine.id, "marine-life", "invertebrates"),
    equipment,
    additives,
  };
  const child = (parent: { id: string }, name: string, livestock: boolean) => category(name, slugify(name), parent.id, livestock);

  // ── Quantity products (fish, inverts, equipment, additives) ──
  for (const [position, p] of products.entries()) {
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
      specs: details(p.isLivestock ? p.facts : p.specs),
      publishedAt: new Date(now - 7 * DAY - position),
      firstPublishedAt: new Date(now - 7 * DAY - position),
    };
    const product = await prisma.product.upsert({ where: { slug: p.slug }, update: data, create: { ...data, slug: p.slug } });
    await attachPhoto({ productId: product.id }, p.photo, p.name, p.representativePhoto ?? false);
    for (const [i, v] of p.variants.entries()) {
      const sku = `${p.slug}-${v.id}`;
      const variant = await prisma.productVariant.upsert({
        where: { sku },
        update: { name: v.name, priceCents: v.priceCents, sortOrder: i },
        create: { productId: product.id, sku, name: v.name, priceCents: v.priceCents, sortOrder: i },
      });
      // TEST stock per outlet: a few sizes keep part of their stock at Yishun, the rest at Changi Road.
      const atYishun = Math.min(v.stock, yishunStock[v.id] ?? 0);
      for (const [outletId, onHand] of [[changiId, v.stock - atYishun], ...(atYishun > 0 ? [[yishunId, atYishun] as const] : [])] as const)
        await prisma.inventoryItem.upsert({
          where: { variantId_outletId: { variantId: variant.id, outletId } },
          update: { onHand, reserved: 0, lowStockThreshold: p.lowStockThreshold },
          create: { variantId: variant.id, outletId, onHand, lowStockThreshold: p.lowStockThreshold },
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
      create: { number, fulfilmentMethod: "COLLECTION", collectionOutletId: changiId, ...data },
    });
    await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
    await prisma.stockReservation.deleteMany({ where: { orderId: order.id } });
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
      // TEST collections alternate between the two outlets, so the order screens show both.
      collectionOutletId: o.method === "Delivery" ? null : k % 2 ? yishunId : changiId,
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
    // A paid order took its money through HitPay: one COMPLETED payment for the total, with test-looking ids, so the
    // admin's customer totals, reports and Overview agree on seeded data.
    if (o.payment === "PAID") {
      // Where each counted line was taken from (as the webhook records a sale): Changi Road, so a cancel returns it there.
      for (const line of await prisma.orderItem.findMany({ where: { orderId: order.id, variantId: { not: null } } })) {
        const row = await prisma.inventoryItem.findUniqueOrThrow({ where: { variantId_outletId: { variantId: line.variantId!, outletId: changiId } } });
        await prisma.stockReservation.create({
          data: {
            orderId: order.id,
            inventoryItemId: row.id,
            quantity: line.quantity,
            status: "CONSUMED",
            expiresAt: order.createdAt,
            resolvedAt: order.createdAt,
          },
        });
      }
      const { totalCents, createdAt } = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { totalCents: true, createdAt: true } });
      const payment = {
        orderId: order.id,
        providerPaymentId: `seed-pay-${o.number}`,
        amountCents: totalCents,
        status: "COMPLETED" as const,
        method: "paynow_online",
        paidAt: new Date(createdAt.getTime() + 2 * 60_000),
        refundedCents: 0,
      };
      await prisma.payment.upsert({
        where: { providerPaymentRequestId: `seed-pr-${o.number}` },
        update: payment,
        create: { providerPaymentRequestId: `seed-pr-${o.number}`, ...payment },
      });
    }
  }

  // ── Species templates and unique specimens ──
  for (const [position, s] of specimens.entries()) {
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
      publishedAt: new Date(now - 30 * DAY),
      firstPublishedAt: new Date(now - 30 * DAY),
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
    const listed = new Date(now - s.listedDaysAgo * DAY - position);
    const fields = {
      productId: species.id,
      outletId: (await prisma.outlet.findUniqueOrThrow({ where: { slug: s.outlet }, select: { id: true } })).id,
      priceCents: s.priceCents,
      status: s.status,
      specimenNotes: s.notes,
      sizeNote: `${s.sizeCm} cm`,
      publishedAt: listed,
      firstPublishedAt: s.status === "DRAFT" ? null : listed,
      soldPriceCents: s.status === "SOLD" ? s.priceCents : null,
      reservedOrderId: order?.id ?? null,
      reservedUntil: order ? FAR_FUTURE : null,
      soldChannel: s.status === "SOLD" ? ("IN_STORE" as const) : null,
      soldAt: s.status === "SOLD" ? listed : null,
    };
    const row = await prisma.specimen.upsert({ where: { code }, update: fields, create: { code, ...fields } });
    await attachPhoto({ specimenId: row.id }, s.photo, `${s.species} ${code}`);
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
