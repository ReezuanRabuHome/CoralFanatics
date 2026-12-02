import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { DAYS, readHours, type Day, type OpeningHours } from "@/lib/stores";
import { collectionWindowsOn } from "@/modules/checkout/rules";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { forgetOutlets, toOutlet, type Outlet } from "./read";

/**
 * Settings → Outlets (outlets design, decision 1): the Owner adds, edits, closes and reopens outlets
 * (`settings.manage`; whether Staff may too is open for the owner). Every change is audited with its before and after.
 *
 * A closed outlet stays in history (orders, movements), takes no new stock, corals or collections and is hidden from
 * shoppers. Closing is refused while the outlet still holds corals or stock: staff move them first (outletHoldings
 * names what is there).
 *
 * Lock order: the outlet row comes before everything else (ADR 0006, step 0). Closing takes it FOR UPDATE and only
 * then counts what it holds; every writer that puts a coral or stock at an outlet takes it FOR SHARE first and checks
 * it is open (lockOpenOutlet). So a close and a move into the outlet can't both succeed.
 */

type Tx = Prisma.TransactionClient;
export const NO_OUTLETS = "Only the Owner can change outlets.";
const requireOutlets = (actor: Actor) => requireCan(actor, "settings.manage", NO_OUTLETS);

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const dayHours = z
  .object({ opens: z.string().trim(), closes: z.string().trim() })
  .nullable()
  .optional()
  .transform((h, ctx) => {
    if (!h || (!h.opens && !h.closes)) return null;
    if (!HHMM.test(h.opens) || !HHMM.test(h.closes)) {
      ctx.addIssue({ code: "custom", message: "Enter opening times as HH:MM, for example 12:00." });
      return z.NEVER;
    }
    if (h.opens >= h.closes) {
      ctx.addIssue({ code: "custom", message: "Each day must close after it opens." });
      return z.NEVER;
    }
    return { opens: h.opens, closes: h.closes };
  });

const fieldsSchema = z.object({
  name: z.string().trim().min(1, "Enter the outlet's name.").max(60, "Keep the name under 60 characters."),
  shortName: z.string().trim().min(1, "Enter a short name, for example Yishun.").max(24, "Keep the short name under 24 characters."),
  addressLines: z.preprocess(
    (v) => (typeof v === "string" ? v.split("\n") : v),
    z
      .array(z.string().trim().max(80, "Keep each address line under 80 characters."))
      .transform((l) => l.filter(Boolean))
      .pipe(z.array(z.string()).min(1, "Enter the street address.").max(3, "Up to 3 address lines.")),
  ),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter a 6-digit postal code."),
  hours: z.object(Object.fromEntries(DAYS.map((d) => [d, dayHours])) as Record<Day, typeof dayHours>),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});
const idSchema = z.object({ id: z.string().min(1).max(40) });

/** "Changi Road" → "changi-road". */
export const outletSlug = (shortName: string) =>
  shortName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

const cleanHours = (h: Record<Day, { opens: string; closes: string } | null>): OpeningHours =>
  Object.fromEntries(DAYS.flatMap((d) => (h[d] ? [[d, h[d]]] : []))) as OpeningHours;

// ── What an outlet holds ──

export type OutletHoldings = {
  /** Corals and unique pieces still there (not sold, not lost), by ID. */
  corals: string[];
  /** Sizes with stock on hand or in checkouts there. */
  stock: { label: string; onHand: number; reserved: number }[];
  /** Collections booked there and not yet collected (orders on hold or paid), by number. */
  collections?: string[];
};

/** What still sits at an outlet. Closing is refused while any of it is there. */
export async function outletHoldings(db: Tx | typeof prisma, outletId: string): Promise<OutletHoldings> {
  // Pieces still in the shop: anything but sold in store, lost, or sold online and handed over. "Handed over" is read
  // through the piece's own sale line (soldOrderItemId), the same test moveCoral uses (review M5).
  const candidates = await db.specimen.findMany({
    where: {
      outletId,
      NOT: [
        { status: "SOLD", soldChannel: "IN_STORE" },
        { status: "UNAVAILABLE", unavailableReason: "LOST" },
      ],
    },
    select: { code: true, status: true, soldOrderItemId: true },
    orderBy: { code: "asc" },
  });
  const saleLines = candidates.flatMap((c) => (c.status === "SOLD" && c.soldOrderItemId ? [c.soldOrderItemId] : []));
  const handedOver = new Set(
    saleLines.length
      ? (
          await db.orderItem.findMany({
            where: { id: { in: saleLines }, order: { fulfilmentStatus: { in: ["COLLECTED", "DELIVERED"] } } },
            select: { id: true },
          })
        ).map((i) => i.id)
      : [],
  );
  const corals = candidates.filter((c) => !(c.soldOrderItemId && handedOver.has(c.soldOrderItemId)));
  const rows = await db.inventoryItem.findMany({
    where: { outletId, OR: [{ onHand: { gt: 0 } }, { reserved: { gt: 0 } }] },
    select: { onHand: true, reserved: true, variant: { select: { name: true, product: { select: { name: true } } } } },
    orderBy: [{ variant: { product: { name: "asc" } } }, { variant: { sortOrder: "asc" } }],
  });
  const collections = await db.order.findMany({
    where: {
      collectionOutletId: outletId,
      status: { in: ["PENDING_PAYMENT", "CONFIRMED"] },
      fulfilmentStatus: { notIn: ["COLLECTED", "CANCELLED"] },
    },
    select: { number: true },
    orderBy: { number: "asc" },
  });
  return {
    collections: collections.map((o) => o.number),
    corals: corals.map((c) => c.code),
    stock: rows.map((r) => ({ label: `${r.variant.product.name} (${r.variant.name})`, onHand: r.onHand, reserved: r.reserved })),
  };
}

const list = (items: string[], max = 5) => (items.length > max ? `${items.slice(0, max).join(", ")} and ${items.length - max} more` : items.join(", "));

/** "Yishun still holds 2 corals (CF-SPS-0142, CF-LPS-0089) and stock of 1 size (Reef Salt (7 kg): 4). Move them first." */
export function holdingsMessage(name: string, h: OutletHoldings): string | null {
  const parts: string[] = [];
  if (h.corals.length) parts.push(`${h.corals.length} ${h.corals.length === 1 ? "coral" : "corals"} (${list(h.corals)})`);
  if (h.stock.length)
    parts.push(
      `stock of ${h.stock.length} ${h.stock.length === 1 ? "size" : "sizes"} (${list(
        h.stock.map((s) => `${s.label}: ${s.onHand}${s.reserved ? `, ${s.reserved} in checkouts` : ""}`),
        3,
      )})`,
    );
  const holds = parts.length ? `${name} still holds ${parts.join(" and ")}. Move them to another outlet first.` : null;
  const booked = h.collections?.length
    ? `${h.collections.length} ${h.collections.length === 1 ? "order is" : "orders are"} to be collected there (${list(h.collections)}).`
    : null;
  return [holds, booked].filter(Boolean).join(" ") || null;
}

/**
 * The outlet row, FOR SHARE, for a writer about to put a coral or stock there; refused when it is closed or gone.
 * Take it before any product, stock or coral lock (ADR 0006, step 0).
 */
export async function lockOpenOutlet(tx: Tx, outletId: string): Promise<{ id: string; name: string; shortName: string; hours: OpeningHours }> {
  const [o] = await tx.$queryRaw<{ id: string; name: string; shortName: string; active: boolean; hours: unknown }[]>`
    SELECT id, name, "shortName", active, hours FROM "Outlet" WHERE id = ${outletId} FOR SHARE`;
  if (!o) return refuse("That outlet no longer exists.");
  if (!o.active) refuse(`${o.name} is closed.`);
  // The hours as they are now, under the lock: checkout checks a collection's day and time against these (review M2).
  return { id: o.id, name: o.name, shortName: o.shortName, hours: readHours(o.hours) };
}

// ── Reading ──

export type AdminOutlet = Outlet & { holdings: OutletHoldings };

export function listOutletsForAdmin(actor: Actor): Promise<Result<{ outlets: AdminOutlet[] }>> {
  return run(async () => {
    await requireOutlets(actor);
    const rows = await prisma.outlet.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
    const outlets = await Promise.all(rows.map(async (r) => ({ ...toOutlet(r), holdings: await outletHoldings(prisma, r.id) })));
    return { outlets };
  });
}

// ── Changes ──

const snapshot = (o: {
  name: string;
  shortName: string;
  slug: string;
  addressLines: string[];
  postalCode: string;
  hours: unknown;
  sortOrder: number;
  active: boolean;
}) => ({
  name: o.name,
  shortName: o.shortName,
  slug: o.slug,
  addressLines: o.addressLines,
  postalCode: o.postalCode,
  hours: o.hours,
  sortOrder: o.sortOrder,
  active: o.active,
});

const audit = (tx: Tx, actor: Actor, action: string, id: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "outlet", entityId: id, before, after }, tx);

/** Refuses a short name or slug another outlet uses (shoppers filter by them). */
async function checkUnique(tx: Tx, shortName: string, slug: string, exceptId?: string) {
  if (!slug) refuse("The short name needs at least one letter or number.");
  const clash = await tx.outlet.findFirst({
    where: { OR: [{ slug }, { shortName: { equals: shortName, mode: "insensitive" } }], ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { name: true },
  });
  if (clash) refuse(`${clash.name} already uses that short name.`);
}

/** Serialises outlet saves (unique short names, the next sort order). */
const lockOutletList = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('outlets'))`;

export function createOutlet(actor: Actor, input: unknown): Promise<Result<{ id: string }>> {
  return run(async () => {
    await requireOutlets(actor);
    const d = parse(fieldsSchema, input);
    const slug = outletSlug(d.shortName);
    const id = await prisma.$transaction(async (tx) => {
      await lockOutletList(tx);
      await checkUnique(tx, d.shortName, slug);
      const last = await tx.outlet.aggregate({ _max: { sortOrder: true } });
      const created = await tx.outlet.create({
        data: {
          name: d.name,
          shortName: d.shortName,
          slug,
          addressLines: d.addressLines,
          postalCode: d.postalCode,
          hours: cleanHours(d.hours),
          sortOrder: d.sortOrder ?? (last._max.sortOrder ?? -1) + 1,
        },
      });
      await audit(tx, actor, "outlet.created", created.id, undefined, snapshot(created));
      return created.id;
    });
    forgetOutlets();
    return { id };
  });
}

/**
 * Collections still to collect at an outlet whose booked day and time the new hours no longer offer (review M2): the
 * edit still saves, and the Owner is told which orders to rearrange.
 */
async function bookingsOutsideHours(tx: Tx, outletId: string, hours: OpeningHours): Promise<string[]> {
  const booked = await tx.order.findMany({
    where: {
      collectionOutletId: outletId,
      status: { in: ["PENDING_PAYMENT", "CONFIRMED"] },
      fulfilmentStatus: { notIn: ["COLLECTED", "CANCELLED"] },
      scheduledDate: { not: null },
    },
    select: { number: true, scheduledDate: true, scheduledWindow: true },
    orderBy: { number: "asc" },
  });
  return booked.filter((o) => !collectionWindowsOn(o.scheduledDate!.toISOString().slice(0, 10), hours).includes(o.scheduledWindow ?? "")).map((o) => o.number);
}

export function updateOutlet(actor: Actor, input: unknown): Promise<Result<{ warning?: string }>> {
  return run(async () => {
    await requireOutlets(actor);
    const { id } = parse(idSchema, input);
    const d = parse(fieldsSchema, input);
    const slug = outletSlug(d.shortName);
    const warning = await prisma.$transaction(async (tx) => {
      await lockOutletList(tx);
      const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Outlet" WHERE id = ${id} FOR UPDATE`;
      if (!locked) refuse("That outlet no longer exists.");
      const before = await tx.outlet.findUniqueOrThrow({ where: { id } });
      await checkUnique(tx, d.shortName, slug, id);
      const after = await tx.outlet.update({
        where: { id },
        data: {
          name: d.name,
          shortName: d.shortName,
          slug,
          addressLines: d.addressLines,
          postalCode: d.postalCode,
          hours: cleanHours(d.hours),
          ...(d.sortOrder !== undefined ? { sortOrder: d.sortOrder } : {}),
        },
      });
      if (JSON.stringify(snapshot(before)) !== JSON.stringify(snapshot(after))) await audit(tx, actor, "outlet.updated", id, snapshot(before), snapshot(after));
      const outside = await bookingsOutsideHours(tx, id, cleanHours(d.hours));
      return outside.length
        ? `${outside.length} ${outside.length === 1 ? "collection is" : "collections are"} booked at a time these hours no longer offer: ${outside.join(", ")}. Contact the customer to rearrange.`
        : undefined;
    });
    forgetOutlets();
    return warning ? { warning } : {};
  });
}

/**
 * Closes an outlet: refused while it holds corals or stock (the message names them), and for the last open outlet
 * (the shop always needs one to sell from).
 */
export function closeOutlet(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireOutlets(actor);
    const { id } = parse(idSchema, input);
    await prisma.$transaction(async (tx) => {
      const [o] = await tx.$queryRaw<{ id: string; name: string; active: boolean }[]>`SELECT id, name, active FROM "Outlet" WHERE id = ${id} FOR UPDATE`;
      if (!o) return refuse("That outlet no longer exists.");
      if (!o.active) return;
      const open = await tx.outlet.count({ where: { active: true, id: { not: id } } });
      if (!open) refuse("This is the only open outlet. Open or add another one first.");
      const message = holdingsMessage(o.name, await outletHoldings(tx, id));
      if (message) refuse(message);
      await tx.outlet.update({ where: { id }, data: { active: false } });
      await audit(tx, actor, "outlet.closed", id, { active: true }, { active: false, name: o.name });
    });
    forgetOutlets();
    return {};
  });
}

export function reopenOutlet(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireOutlets(actor);
    const { id } = parse(idSchema, input);
    await prisma.$transaction(async (tx) => {
      const [o] = await tx.$queryRaw<{ id: string; name: string; active: boolean }[]>`SELECT id, name, active FROM "Outlet" WHERE id = ${id} FOR UPDATE`;
      if (!o) return refuse("That outlet no longer exists.");
      if (o.active) return;
      await tx.outlet.update({ where: { id }, data: { active: true } });
      await audit(tx, actor, "outlet.reopened", id, { active: false }, { active: true, name: o.name });
    });
    forgetOutlets();
    return {};
  });
}
