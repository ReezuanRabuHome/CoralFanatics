import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { livestockTermsAccepted } from "@/modules/policies/content";
import { TERMS_CHANGED } from "@/modules/policies/messages";
import { env } from "@/env";
import { Prisma, type ActorType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { withDeadlockRetry } from "@/lib/db-retry";
import { paymentPageEndsAt } from "@/lib/hold";
import { limiterKey } from "@/modules/auth/client-ip";
import { createPaymentRequest, PaymentStartError } from "@/modules/payments/hitpay";
import { parse, Refusal, refuse } from "@/modules/shared/service";
import { MAX_BAG_LINES, MAX_LINE_QTY } from "@/modules/storefront/bag-lines";
import { categoryTree } from "@/modules/storefront/map";
import { isVisibleSpecimen, visibleProductWhere } from "@/modules/storefront/visibility";
import { PHONE_MESSAGE, POSTAL_MESSAGE, type CheckoutCode } from "./contact";
import { allocate } from "@/modules/inventory/stock";
import type { OpeningHours } from "@/lib/stores";
import { activeOutlets } from "@/modules/outlets/read";
import { lockOpenOutlet } from "@/modules/outlets/service";
import { memberDiscount } from "@/modules/memberships/discount";
import { MemberCodeRefusal, memberForCheckout, type MemberTerms } from "@/modules/memberships/checkout";
import { normaliseCode } from "@/modules/memberships/rules";
import { getStoreDetails, readStoreDetails } from "@/modules/store-details/read";
import type { DeliveryFee } from "./fees";
import { checkoutDates, computeTotals, isPostalCode, normalisePhone, termsVersion, windowsFor, type Method } from "./rules";

/**
 * Placing an order (Phase 5 spec, decisions 2 to 4) and releasing its hold.
 *
 * Lock order (ADR 0006), the same in placeOrder, releaseOrder and the payment webhook:
 *   0. placeOrder only: an advisory lock on the idempotency key, so two identical requests run one after the other;
 *      then advisory locks on the visitor's key and the email (in sorted order), under which the open holds are
 *      counted, so two checkouts from one visitor or for one email can't both pass the limit (security review M1).
 *      These are taken by placeOrder alone and before any row lock, so they can't form a cycle with anyone.
 *      Then, still placeOrder only: the collection outlet (FOR SHARE), then the membership of a member code (FOR SHARE,
 *      memberForCheckout), so an End now, a Change code or a change of rate or coverage waits for the order or is seen
 *      by it. The admin's membership writes take that one row FOR UPDATE and no other lock, so no cycle can form.
 *      releaseOrder and the webhook: the order row (FOR UPDATE, then a conditional UPDATE), so exactly one of
 *      "paid" and "released" wins.
 *   1. a share lock on every product in the order, in one statement, in ascending product id. It is taken through
 *      the order's lines (sizes and corals), so the lookup and the lock are one step. Product and size state
 *      (archived, published, active, max per order, collection only) is read only after this.
 *   2. placeOrder only: the order-number row (OrderSequence), then the customer row, then the new order row.
 *      Only placeOrder takes these, always at this point and before any stock or coral, so they can't form a
 *      cycle with anyone. The order must exist before step 4: a reserved coral points at it (foreign key and the
 *      Specimen_reservation check).
 *   3. the stock rows (InventoryItem): every row of the order's sizes at an open outlet, locked FOR UPDATE in one
 *      statement in ascending id; then each line takes its units from those rows (allocate: the collection outlet
 *      first, then the outlet with the most), one conditional UPDATE and one StockReservation per row used. A line may
 *      span outlets.
 *   4. the corals (Specimen), one conditional UPDATE each, in ascending id.
 *   5. the remaining inserts (order lines, stock reservations, history, movements, audit).
 * Staff stock writers take product share -> stock row; staff catalogue edits take the product FOR UPDATE; so every
 * writer meets the shared rows in the same order (product, stock, coral) and no cycle can form. PostgreSQL still
 * aborts any rare deadlock it finds (40P01); each transaction here is retried once when that happens.
 *
 * System writers never use the inventory service's lockItem or its staff-only refusals: a held or paid order on an
 * archived size or species still has to be released or sold.
 *
 * Reserving and releasing counted stock change `reserved`, not `onHand`, so they write no InventoryMovement (only
 * the sale does, in the webhook). A coral's status change does write one (STATUS_CHANGE), as every coral status
 * change does, so its history shows the hold.
 */

type Tx = Prisma.TransactionClient;
const TX = { maxWait: 15_000, timeout: 30_000 };
/** Namespace for advisory locks taken on idempotency keys (the two-int form, so it can't meet a single-key lock). */
const IDEMPOTENCY_LOCK = 50_001;
/** Namespace for advisory locks on a visitor's key and an email while their open holds are counted. */
const HOLDS_LOCK = 50_002;
/** Unpaid orders whose hold hasn't ended, at most, per visitor (IPv4 address or IPv6 /64) and per email. */
export const MAX_OPEN_HOLDS = 2;
export const TOO_MANY_HOLDS = "You already have two orders waiting for payment. Please pay for or cancel one of them first, or try again in a few minutes.";
/** How long a repeated request waits for the first one to finish starting the payment. */
const REPLAY_WAIT_MS = 12_000;

export const PAYMENT_FAILED = "We couldn't start the payment. Nothing was charged. Please try again.";
export const TERMS_REQUIRED = "Please accept the livestock terms to continue.";
const COLLECTION_ONLY = "Some items can only be collected in store.";
export const CHECKOUT_ENDED = "This checkout has ended. Please check your bag and try again.";
export const ALREADY_PAID = "This order has already been paid.";
export const STILL_STARTING = "We're still starting the payment for this order. Please try again in a moment.";
const NO_LONGER = "is no longer available.";

// ── Input ──

const EMAIL = "Please enter a valid email address.";
const COLLECT_FROM = "Please choose the outlet you'll collect from.";
const PHONE = PHONE_MESSAGE;
const ITEM = "Something in your bag isn't valid. Please refresh the page.";
const CHOOSE_DATE = "Please choose a date from the list.";
const CHOOSE_TIME = "Please choose a time from the list.";
export const lineSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("specimen"),
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9-]{1,40}$/, ITEM),
    }),
    z.object({
      kind: z.literal("variant"),
      variantId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, ITEM),
      qty: z.number(ITEM).int(ITEM).min(1, ITEM).max(MAX_LINE_QTY, ITEM),
    }),
  ],
  { error: ITEM },
);

/** What the checkout page sends: ids and quantities, never prices. Anything else is dropped. */
const inputSchema = z.object({
  lines: z.array(lineSchema, { error: "Your bag is empty." }).min(1, "Your bag is empty.").max(MAX_BAG_LINES, "Your bag has too many lines."),
  email: z.string({ error: EMAIL }).trim().toLowerCase().max(254, EMAIL).pipe(z.email(EMAIL)),
  name: z.string({ error: "Please enter your full name." }).trim().min(1, "Please enter your full name.").max(100, "Please shorten your name."),
  phone: z.string({ error: PHONE }).max(30, PHONE),
  method: z.enum(["COLLECTION", "DELIVERY"], { error: "Please choose collection or delivery." }),
  /** Where to collect (outlets design, decision 5). Left out on a collection: the first open outlet. */
  collectionOutletId: z.string({ error: COLLECT_FROM }).max(40, COLLECT_FROM).optional(),
  /** Left out when the bag holds a pre-order: the day is arranged when it arrives (pre-order design). Otherwise required. */
  date: z.string({ error: "Please choose a date from the list." }).max(10, "Please choose a date from the list.").optional(),
  window: z.string({ error: "Please choose a time from the list." }).max(40, "Please choose a time from the list.").optional(),
  address: z
    .object({
      postalCode: z.string().trim(),
      street: z.string().trim().max(200, "Please shorten the street."),
      unit: z.string().trim().max(20, "Please shorten the unit number.").optional(),
      building: z.string().trim().max(100, "Please shorten the building name.").optional(),
    })
    .optional(),
  livestockTermsAccepted: z.boolean().optional().default(false),
  /** The terms version the page showed (a hash of the text): refused with TERMS_CHANGED when the terms changed since. */
  livestockTermsVersion: z
    .string()
    .regex(/^[0-9a-f]{12}$/, ITEM)
    .optional(),
  idempotencyKey: z.string({ error: ITEM }).regex(/^[A-Za-z0-9_-]{16,100}$/, ITEM),
  note: z.string().trim().max(500, "Please keep the note under 500 characters.").optional(),
  /** A member code as typed (memberships design): checked and priced on the server; never a discount or a rate. */
  memberCode: z.string({ error: "Please check the member code." }).max(40, "Please check the member code.").optional(),
});
export type PlaceOrderInput = z.input<typeof inputSchema>;
/** The outlet a collection is collected from: its id, name and opening hours (which set the days and windows). */
type CollectAt = { id: string; name: string; hours: OpeningHours };
type Details = z.output<typeof inputSchema> & { phone: string; collectAt: CollectAt | null };
/** One bag line as placeOrder reads it: a coral code, or a size id and quantity. */
export type CheckoutLine = z.output<typeof lineSchema>;
type Line = CheckoutLine;

/**
 * Checks everything else against the same rules the page shows; a collection's days and windows are its outlet's, a
 * delivery's times the Store details' (checked again inside the order's transaction).
 */
function checkDetails(d: z.output<typeof inputSchema>, now: Date, collectAt: CollectAt | null, deliverySlots: readonly string[]): Details {
  const phone = normalisePhone(d.phone) ?? refuse(PHONE);
  if (d.method === "DELIVERY") {
    if (!d.address || !isPostalCode(d.address.postalCode)) refuse(POSTAL_MESSAGE);
    if (!d.address!.street) refuse("Please enter your block and street.");
  }
  // No day sent: only a bag with a pre-order may do that, which the order's transaction checks (pre-order design).
  if (d.date !== undefined || d.window !== undefined) {
    const hours = collectAt?.hours ?? {};
    if (!checkoutDates(now, d.method, hours).some((x) => x.value === d.date)) refuse(CHOOSE_DATE);
    if (!windowsFor(d.method, d.date ?? "", now, hours, deliverySlots).includes(d.window ?? "")) refuse(CHOOSE_TIME);
  }
  return { ...d, phone, collectAt: d.method === "COLLECTION" ? collectAt : null };
}

/** The open outlet a collection is for: the one chosen, or the first open outlet when none was sent. */
async function collectionOutlet(d: z.output<typeof inputSchema>): Promise<CollectAt | null> {
  if (d.method !== "COLLECTION") return null;
  const open = await activeOutlets();
  const o = d.collectionOutletId ? open.find((x) => x.id === d.collectionOutletId) : open[0];
  return o ? { id: o.id, name: o.name, hours: o.hours } : refuse(COLLECT_FROM);
}

/** The member code sent, in capitals, or null when none was typed. */
const memberCodeOf = (d: { memberCode?: string }): string | null => (d.memberCode ? normaliseCode(d.memberCode) : "") || null;

/**
 * A fingerprint of what is being bought and how: the lines (merged and sorted), method, date, window, email, for
 * delivery the address, and the member code (only when one is sent, so a request without one hashes as before). A
 * reused idempotency key must come with the same fingerprint, so a shopper is never sent to pay for an older bag or
 * with another code.
 */
function requestHash(d: z.output<typeof inputSchema>): string {
  const { codes, qty } = mergeLines(d.lines);
  const a = d.method === "DELIVERY" ? d.address : undefined;
  const member = memberCodeOf(d);
  return sha256(
    JSON.stringify({
      corals: [...codes].sort(ascending),
      sizes: [...qty].sort(([x], [y]) => ascending(x, y)),
      method: d.method,
      outlet: d.method === "COLLECTION" ? (d.collectionOutletId ?? null) : null,
      date: d.date ?? null,
      window: d.window ?? null,
      email: d.email,
      address: a ? [a.postalCode, a.street, a.unit ?? "", a.building ?? ""] : null,
      ...(member ? { member } : {}),
    }),
  );
}

// ── Results ──

export type GoneItems = { codes: string[]; variants: { variantId: string; available: number }[] };
/** The member discount an order took, as the shopper sees it: the rate and amount, never the code. */
export type MemberDiscountView = { ratePercent: number; cents: number };

/** The member discount as the shopper sees it (hold panel, confirmation and lookup), null without a member snapshot. */
export const memberDiscountOf = (o: { memberRatePercent: number | null; discountCents: number }): MemberDiscountView | null =>
  o.memberRatePercent !== null ? { ratePercent: o.memberRatePercent, cents: o.discountCents } : null;

/**
 * `totalCents` is the server's total (what HitPay is asked for), so the hold panel shows the amount the shopper will
 * pay, and `memberDiscount` the member discount row above it (null without one).
 */
export type PlacedOrder = {
  number: string;
  checkoutUrl: string;
  holdEndsAt: Date;
  totalCents: number;
  memberDiscount: MemberDiscountView | null;
  accessToken: string | null;
};
/** `code: "BAG_CHANGED"`: the idempotency key was reused for a different request; the page makes a new key and tries again. */
export type PlaceOrderResult = ({ ok: true } & PlacedOrder) | { ok: false; error: string; gone?: GoneItems; code?: CheckoutCode };
export const BAG_CHANGED = "Your bag changed. Please try again.";
/** The member-code limit's words (10 checks in 15 minutes per visitor, through Apply or Pay). */
export const MEMBER_CODE_TOO_MANY = "Too many attempts. Please wait 15 minutes and try again.";

type GoneLine = { key: string; message: string } & ({ code: string } | { variantId: string; available: number });

/** Items that can't be had: every one is named, and the whole order is rolled back. */
class GoneRefusal extends Refusal {
  constructor(readonly lines: GoneLine[]) {
    super(lines.map((l) => l.message).join(" "));
  }
  get gone(): GoneItems {
    return {
      codes: this.lines.flatMap((l) => ("code" in l ? [l.code] : [])),
      variants: this.lines.flatMap((l) => ("variantId" in l ? [{ variantId: l.variantId, available: l.available }] : [])),
    };
  }
}

const justBought = (code: string): GoneLine => ({ key: `s:${code}`, code, message: `${code} was just bought by someone else.` });
const shortOf = (variantId: string, label: string, available: number): GoneLine => ({
  key: `v:${variantId}`,
  variantId,
  available,
  message: available > 0 ? `Only ${available} left of ${label}.` : `${label} is sold out.`,
});

// ── Pricing ──

export type PricedItem = {
  key: string;
  productId: string;
  productName: string;
  label: string;
  qty: number;
  unitCents: number;
  isLivestock: boolean;
  maxPerOrder: number | null;
  collectionOnly: boolean;
  imageKey: string | null;
  /** The item's top-level category (Corals, Marine life, Equipment, Additives…): what a membership's coverage is chosen from. */
  sectionId: string | null;
} & (
  | { kind: "specimen"; specimenId: string; code: string }
  /** `preOrder`: ordered in for the customer; the line never holds or takes stock (pre-order design). */
  | { kind: "variant"; variantId: string; variantName: string; sku: string; preOrder: boolean }
);

/** Merges repeated lines: one coral once, one size with its quantities added. Request order is kept. */
function mergeLines(lines: Line[]): { codes: string[]; qty: Map<string, number>; keys: string[] } {
  const codes: string[] = [];
  const qty = new Map<string, number>();
  const keys: string[] = [];
  for (const l of lines) {
    const key = l.kind === "specimen" ? `s:${l.code}` : `v:${l.variantId}`;
    if (!keys.includes(key)) keys.push(key);
    if (l.kind === "specimen") {
      if (!codes.includes(l.code)) codes.push(l.code);
    } else qty.set(l.variantId, (qty.get(l.variantId) ?? 0) + l.qty);
  }
  return { codes, qty, keys };
}

const firstImage = { select: { r2KeyBase: true }, orderBy: [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }], take: 1 };

/** What a member code covered, as the order keeps it: the section names as they read when the order was placed. */
export type MemberCovers = { all: true } | { all: false; sections: { id: string; name: string }[] };

/**
 * Prices the lines from the database, and finds the ones a shopper can't buy (hidden, archived, unknown, or
 * a coral that isn't AVAILABLE). Call it with the product share locks held: it reads product and size state.
 * It uses the shop's own visibility rules, so checkout sells exactly what the shop shows.
 *
 * With a member's terms, the discount is the rate × the covered item lines (memberDiscount), one amount for the order;
 * free delivery is judged on the items before it (computeTotals). `uncovered` names the items it leaves out. `fee` is
 * the Store details' delivery fee, read by the caller in the same transaction (readStoreDetails).
 */
export async function priceOrder(
  tx: Tx,
  lines: Line[],
  method: Method,
  member: MemberTerms | null,
  fee: DeliveryFee,
): Promise<{
  items: PricedItem[];
  unavailable: GoneLine[];
  subtotalCents: number;
  discountCents: number;
  uncovered: string[];
  memberCovers: MemberCovers | null;
  deliveryFeeCents: number;
  totalCents: number;
  containsLivestock: boolean;
  collectionOnly: boolean;
  /** A line is a pre-order: the order waits for it and has no day picked at checkout. */
  hasPreOrder: boolean;
}> {
  const { codes, qty, keys } = mergeLines(lines);
  const variantIds = [...qty.keys()];
  const productSelect = { name: true, isLivestock: true, categoryId: true, maxPerOrder: true, collectionOnly: true, preOrder: true, images: firstImage };
  const [tree, corals, sizes] = await Promise.all([
    tx.category
      .findMany({ select: { id: true, parentId: true, name: true, slug: true, status: true, specimenCode: true, description: true, sortOrder: true } })
      .then(categoryTree),
    tx.specimen.findMany({
      where: { code: { in: codes } },
      select: {
        id: true,
        code: true,
        priceCents: true,
        status: true,
        productId: true,
        product: { select: { ...productSelect, status: true } },
        outlet: { select: { active: true } },
        images: firstImage,
      },
    }),
    tx.productVariant.findMany({
      where: { id: { in: variantIds } },
      select: {
        id: true,
        name: true,
        sku: true,
        priceCents: true,
        status: true,
        productId: true,
        product: { select: { ...productSelect, _count: { select: { variants: { where: { status: "ACTIVE" } } } } } },
      },
    }),
  ]);
  const visibleProducts = new Set(
    (await tx.product.findMany({ where: { AND: [visibleProductWhere, { id: { in: sizes.map((v) => v.productId) } }] }, select: { id: true } })).map(
      (p) => p.id,
    ),
  );

  const found = new Map<string, PricedItem>();
  const missing = new Map<string, GoneLine>();
  for (const code of codes) {
    const s = corals.find((c) => c.code === code);
    const key = `s:${code}`;
    // Sellable and the reason it isn't are both decided from this one row (one read), so a coral taken by
    // another checkout a moment ago always reads "just bought", never "no longer available". Visibility is the
    // shop's own rule (visibleSpecimenWhere), applied to the row: isVisibleSpecimen.
    if (s && s.status === "AVAILABLE" && isVisibleSpecimen(s) && tree.coralType(s.product.categoryId)) {
      found.set(key, {
        key,
        kind: "specimen",
        specimenId: s.id,
        code,
        productId: s.productId,
        productName: s.product.name,
        label: code,
        qty: 1,
        unitCents: s.priceCents,
        isLivestock: true,
        maxPerOrder: s.product.maxPerOrder,
        collectionOnly: s.product.collectionOnly,
        imageKey: s.images[0]?.r2KeyBase ?? s.product.images[0]?.r2KeyBase ?? null,
        sectionId: tree.root(s.product.categoryId)?.id ?? null,
      });
    } else if (s && (s.status === "RESERVED" || s.status === "SOLD")) missing.set(key, justBought(code));
    else missing.set(key, { key, code, message: `${code} ${NO_LONGER}` });
  }
  for (const [variantId, n] of qty) {
    const v = sizes.find((x) => x.id === variantId);
    const key = `v:${variantId}`;
    const label = v ? (v.product._count.variants > 1 ? `${v.product.name} (${v.name})` : v.product.name) : "An item in your bag";
    if (v && v.status === "ACTIVE" && visibleProducts.has(v.productId) && tree.section(v.product.categoryId)) {
      found.set(key, {
        key,
        kind: "variant",
        variantId,
        variantName: v.name,
        sku: v.sku,
        preOrder: v.product.preOrder,
        productId: v.productId,
        productName: v.product.name,
        label,
        qty: n,
        unitCents: v.priceCents,
        isLivestock: v.product.isLivestock,
        maxPerOrder: v.product.maxPerOrder,
        collectionOnly: v.product.collectionOnly,
        imageKey: v.product.images[0]?.r2KeyBase ?? null,
        sectionId: tree.root(v.product.categoryId)?.id ?? null,
      });
    } else missing.set(key, { key, variantId, available: 0, message: `${label} ${NO_LONGER}` });
  }

  const items = keys.flatMap((k) => found.get(k) ?? []);
  const discount = member
    ? memberDiscount(
        items.map((i) => ({ label: i.label, lineCents: i.unitCents * i.qty, sectionId: i.sectionId })),
        member.ratePercent,
        member.coverage,
      )
    : { discountCents: 0, uncovered: [] };
  const totals = computeTotals(
    items.map((i) => ({ unitCents: i.unitCents, qty: i.qty })),
    method,
    fee,
    discount.discountCents,
  );
  // The covered sections' names from the tree as it is now, in the tree's order (the snapshot and the words shown).
  const coverage = member?.coverage;
  const memberCovers: MemberCovers | null = !coverage
    ? null
    : coverage.all
      ? { all: true }
      : {
          all: false,
          sections: tree
            .roots()
            .filter((c) => coverage.sectionIds.includes(c.id))
            .map((c) => ({ id: c.id, name: c.name })),
        };
  return {
    items,
    unavailable: keys.flatMap((k) => missing.get(k) ?? []),
    subtotalCents: totals.subtotalCents,
    discountCents: discount.discountCents,
    uncovered: discount.uncovered,
    memberCovers,
    deliveryFeeCents: totals.deliveryFeeCents,
    totalCents: totals.totalCents,
    containsLivestock: items.some((i) => i.isLivestock),
    collectionOnly: items.some((i) => i.collectionOnly),
    hasPreOrder: items.some((i) => i.kind === "variant" && i.preOrder),
  };
}

/**
 * Whether any size asked for belongs to a pre-order product: a plain read before the locks, so the day can be checked
 * (or skipped) where it always was. priceOrder reads it again under the product locks, and a change in between is
 * refused as a changed bag.
 */
async function asksForPreOrder(tx: Tx, variantIds: string[]): Promise<boolean> {
  if (!variantIds.length) return false;
  return (await tx.productVariant.count({ where: { id: { in: variantIds }, product: { preOrder: true } } })) > 0;
}

// ── Placing ──

/** Code-unit order, the same comparison the staff stock writers sort by (inventory/service.ts), so every writer agrees. */
export const ascending = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const isKeyClash = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && JSON.stringify(e.meta ?? {}).includes("idempotencyKey");

type Reserved = { replay: true } | { replay: false; orderId: string; number: string; totalCents: number; memberDiscount: MemberDiscountView | null };

/**
 * Refuses a third open hold for this visitor or this email (security review M1). The counts run under advisory locks on
 * both keys, taken in sorted order, so parallel checkouts wait for each other and each sees the ones before it once
 * they commit (READ COMMITTED: every statement reads what was committed before it started). A hold that has run out
 * counts no more even before the worker sweeps it; paid, expired and cancelled orders never count. A visitor with no
 * known address ("unknown") is limited by email only: counting everyone without an address as one visitor would stop
 * every checkout at two.
 */
async function checkOpenHolds(tx: Tx, ipKey: string | null, email: string, now: Date): Promise<void> {
  const keys = [`email:${email}`, ...(ipKey ? [`ip:${ipKey}`] : [])].sort(ascending);
  for (const key of keys) await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${HOLDS_LOCK}::int, hashtext(${key}))`;
  const open = { status: "PENDING_PAYMENT" as const, reservationExpiresAt: { gt: now } };
  if ((await tx.order.count({ where: { ...open, contactEmail: email } })) >= MAX_OPEN_HOLDS) refuse(TOO_MANY_HOLDS);
  if (ipKey && (await tx.order.count({ where: { ...open, placedIpKey: ipKey } })) >= MAX_OPEN_HOLDS) refuse(TOO_MANY_HOLDS);
}

/** A stock row of an order's size, as locked: what is left there and where it is. */
type LockedRow = { id: string; variantId: string; outletId: string; onHand: number; reserved: number };

/**
 * Plans counted stock for the sizes, without changing anything (step 3 above): locks every row of these sizes at an
 * open outlet FOR UPDATE, in ascending id, in one statement, then works out each size's rows with allocate (the
 * preferred outlet first, then the most stocked). `plan` has the sizes that can be covered, `available` what each
 * size has across the open outlets. Shared by placeOrder and the late-payment sale in the webhook.
 */
export async function planStock(
  tx: Tx,
  sizes: { variantId: string; qty: number }[],
  preferOutletId: string | null,
): Promise<{ plan: Map<string, { id: string; qty: number }[]>; available: Map<string, number> }> {
  const variantIds = [...new Set(sizes.map((s) => s.variantId))];
  const locked = variantIds.length
    ? await tx.$queryRaw<LockedRow[]>`
        SELECT i.id, i."variantId", i."outletId", i."onHand", i."reserved" FROM "InventoryItem" i
        JOIN "Outlet" o ON o.id = i."outletId"
        WHERE i."variantId" = ANY(${variantIds}::text[]) AND o.active
        ORDER BY i.id FOR UPDATE OF i`
    : [];
  const available = new Map<string, number>();
  const plan = new Map<string, { id: string; qty: number }[]>();
  for (const s of sizes) {
    const rows = locked.filter((r) => r.variantId === s.variantId).map((r) => ({ id: r.id, outletId: r.outletId, available: r.onHand - r.reserved }));
    available.set(
      s.variantId,
      rows.reduce((n, r) => n + Math.max(0, r.available), 0),
    );
    const take = allocate(rows, s.qty, preferOutletId);
    if (take) plan.set(s.variantId, take);
  }
  return { plan, available };
}

/** Reserves the planned rows, ascending id, one conditional UPDATE each (the rows are locked already). */
async function applyHolds(tx: Tx, taken: { id: string; qty: number }[]): Promise<void> {
  for (const t of [...taken].sort((a, b) => ascending(a.id, b.id))) {
    const held = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "InventoryItem" SET "reserved" = "reserved" + ${t.qty}, "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE id = ${t.id} AND "onHand" - "reserved" >= ${t.qty}
      RETURNING id`;
    if (held.length !== 1) throw new Error("A locked stock row changed during checkout");
  }
}

/** The one transaction: locks, checks, reserves every line or nothing, and writes the order. */
async function reserve(tx: Tx, d: Details, now: Date, holdEndsAt: Date, hashes: { token: string; request: string }, ip: string): Promise<Reserved> {
  // 0. One request per idempotency key at a time; a repeat finds the first one's order. Then the open-hold limit.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${IDEMPOTENCY_LOCK}::int, hashtext(${d.idempotencyKey}))`;
  if (await tx.order.findUnique({ where: { idempotencyKey: d.idempotencyKey }, select: { id: true } })) return { replay: true };
  const key = limiterKey(ip);
  const ipKey = key === "unknown" ? null : key;
  await checkOpenHolds(tx, ipKey, d.email, now);
  // The collection outlet, FOR SHARE (ADR 0006, step 0): a close waits for this order, or goes first and we refuse.
  // Its hours are read again under the lock: the day and time must still be on offer (review M2; the page's list
  // came from a cache that can be a few seconds old).
  // A bag with a pre-order has no day: the shop arranges it when the item arrives. Any other order needs one.
  const preOrder = await asksForPreOrder(tx, [...mergeLines(d.lines).qty.keys()]);
  const day = preOrder ? null : d.date && d.window ? { date: d.date, window: d.window } : refuse(d.date ? CHOOSE_TIME : CHOOSE_DATE);
  if (d.collectAt) {
    const at = await lockOpenOutlet(tx, d.collectAt.id);
    if (day && !checkoutDates(now, "COLLECTION", at.hours).some((x) => x.value === day.date)) refuse(CHOOSE_DATE);
    if (day && !windowsFor("COLLECTION", day.date, now, at.hours).includes(day.window)) refuse(CHOOSE_TIME);
  }
  // A member code's membership, FOR SHARE (ADR 0006, step 0): checked on the Singapore day, whatever the page was told
  // at Apply. Ended, changed, unknown or not started: refused with its words (MemberCodeRefusal), nothing held.
  const memberCode = memberCodeOf(d);
  const member = memberCode ? await memberForCheckout(tx, memberCode, now, { lock: true }) : null;
  // The Store details as they are now, in this transaction (a plain read, no lock, so ADR 0006 is unchanged): the fee
  // charged, the delivery times and the livestock terms are what is saved at Pay, whatever the page showed.
  const shop = await readStoreDetails(tx);
  if (day && d.method === "DELIVERY" && !windowsFor("DELIVERY", day.date, now, {}, shop.deliverySlots).includes(day.window)) refuse(CHOOSE_TIME);

  // 1. Product share locks, ascending, through the lines; then read product and size state.
  const { codes, qty } = mergeLines(d.lines);
  await tx.$queryRaw`
    SELECT p.id FROM "Product" p
    WHERE p.id IN (
      SELECT v."productId" FROM "ProductVariant" v WHERE v.id = ANY(${[...qty.keys()]}::text[])
      UNION SELECT s."productId" FROM "Specimen" s WHERE s.code = ANY(${codes}::text[])
    )
    ORDER BY p.id FOR SHARE OF p`;
  const priced = await priceOrder(tx, d.lines, d.method, member, shop.deliveryFee);
  // Switched to or from a pre-order since the plain read above: the day rules no longer fit this bag.
  if (priced.hasPreOrder !== preOrder) refuse(BAG_CHANGED);
  const terms = priced.containsLivestock ? termsVersion(livestockTermsAccepted(shop)) : null;

  // Rules on what is in the order (only when every line is still for sale; a gone line is reported first).
  if (!priced.unavailable.length) {
    const perProduct = new Map<string, { n: number; item: PricedItem }>();
    for (const i of priced.items) perProduct.set(i.productId, { n: (perProduct.get(i.productId)?.n ?? 0) + i.qty, item: i });
    for (const { n, item } of perProduct.values())
      if (item.maxPerOrder !== null && n > item.maxPerOrder) refuse(`You can buy up to ${item.maxPerOrder} of ${item.productName} per order.`);
    if (priced.collectionOnly && d.method === "DELIVERY") refuse(COLLECTION_ONLY);
    if (priced.containsLivestock && !d.livestockTermsAccepted) refuse(TERMS_REQUIRED);
    // The terms the shopper ticked must be the ones saved now: a blank saved since the page loaded is a new version.
    if (terms && d.livestockTermsVersion && d.livestockTermsVersion !== terms) refuse(TERMS_CHANGED);
  }

  // 2. Order number, customer, order.
  const [seq] = await tx.$queryRaw<{ n: number }[]>`UPDATE "OrderSequence" SET "nextValue" = "nextValue" + 1 WHERE id = 1 RETURNING "nextValue" - 1 AS n`;
  const number = `CF-${seq!.n}`;
  const upsertCustomer = () => tx.customer.upsert({ where: { email: d.email }, update: {}, create: { email: d.email, name: d.name, phone: d.phone } });
  let customer = await upsertCustomer();
  // An anonymise of this customer may have committed since the upsert found the row (PDPA, Phase 6): the share lock
  // waits for it and then sees it. The shopper then gets a fresh record by email, never the anonymised one; the lock
  // also keeps a later anonymise waiting until this order exists, so it sees the order as open.
  const [held] = await tx.$queryRaw<{ anonymisedAt: Date | null }[]>`SELECT "anonymisedAt" FROM "Customer" WHERE id = ${customer.id} FOR SHARE`;
  if (held?.anonymisedAt) customer = await upsertCustomer();
  const delivery = d.method === "DELIVERY" && d.address;
  const order = await tx.order.create({
    data: {
      number,
      customerId: customer.id,
      contactEmail: d.email,
      contactName: d.name,
      contactPhone: d.phone,
      fulfilmentMethod: d.method,
      collectionOutletId: d.collectAt?.id ?? null,
      scheduledDate: day ? new Date(`${day.date}T00:00:00Z`) : null,
      scheduledWindow: day?.window ?? null,
      hasPreOrder: preOrder,
      ...(delivery
        ? {
            deliveryRecipient: d.name,
            deliveryPhone: d.phone,
            deliveryPostalCode: delivery.postalCode,
            deliveryStreet: delivery.street,
            deliveryBuilding: delivery.building || null,
            deliveryUnit: delivery.unit || null,
          }
        : {}),
      subtotalCents: priced.subtotalCents,
      discountCents: priced.discountCents,
      // Only a code that takes something off is recorded: one that covers nothing in the bag leaves no snapshot, so
      // the order never reads "Member discount −S$0.00" nor counts among the member's orders.
      ...(member && priced.memberCovers && priced.discountCents > 0
        ? { membershipId: member.membershipId, memberCode: member.code, memberRatePercent: member.ratePercent, memberCovers: priced.memberCovers }
        : {}),
      deliveryFeeCents: priced.deliveryFeeCents,
      gstCents: 0,
      totalCents: priced.totalCents,
      containsLivestock: priced.containsLivestock,
      ...(terms ? { livestockTermsVersion: terms, termsAcceptedAt: now } : {}),
      reservationExpiresAt: holdEndsAt,
      customerNote: d.note || null,
      idempotencyKey: d.idempotencyKey,
      requestHash: hashes.request,
      accessTokenHash: hashes.token,
      placedIpKey: ipKey,
    },
  });

  // 3. Stock: every row of these sizes at an open outlet, locked in ascending id in one statement; then each line takes
  //    its units (allocate: the collection outlet first, then the most stocked), one conditional UPDATE per row used.
  const gone = new Map<string, GoneLine>(priced.unavailable.map((g) => [g.key, g]));
  // A pre-order line holds no stock: it is ordered in for the customer.
  const sizes = priced.items.flatMap((i) => (i.kind === "variant" && !i.preOrder ? [i] : []));
  // A collection takes stock from its own outlet first (outlets design, decision 5); delivery, the most stocked first.
  const preferOutletId = d.collectAt?.id ?? null;
  const stock = await planStock(tx, sizes, preferOutletId);
  for (const s of sizes) if (!stock.plan.has(s.variantId)) gone.set(s.key, shortOf(s.variantId, s.label, stock.available.get(s.variantId) ?? 0));
  const taken = [...stock.plan.values()].flat();
  if (!gone.size) await applyHolds(tx, taken);

  // 4. Corals, ascending id: AVAILABLE to RESERVED for this order, in one conditional UPDATE each.
  const corals = priced.items.flatMap((i) => (i.kind === "specimen" ? [i] : [])).sort((a, b) => ascending(a.specimenId, b.specimenId));
  for (const c of corals) {
    const held = await tx.$queryRaw<{ priceCents: number }[]>`
      UPDATE "Specimen" SET "status" = 'RESERVED', "reservedOrderId" = ${order.id}, "reservedUntil" = ${holdEndsAt}::timestamp, "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE id = ${c.specimenId} AND "status" = 'AVAILABLE' AND "productId" = ${c.productId}
        AND EXISTS (SELECT 1 FROM "Outlet" o WHERE o.id = "Specimen"."outletId" AND o.active)
      RETURNING "priceCents"`;
    // Not held: someone else bought it, or (decided here, in the transaction) its outlet has closed.
    if (!held.length)
      gone.set(
        c.key,
        (await tx.$queryRaw<{ n: number }[]>`SELECT 1 AS n FROM "Specimen" WHERE id = ${c.specimenId} AND "status" = 'AVAILABLE'`).length
          ? { key: c.key, code: c.code, message: `${c.code} ${NO_LONGER}` }
          : justBought(c.code),
      );
    else if (held[0]!.priceCents !== c.unitCents) refuse(`The price of ${c.code} has just changed. Please check your bag and try again.`);
  }

  if (gone.size) {
    const keys = mergeLines(d.lines).keys;
    throw new GoneRefusal(keys.flatMap((k) => gone.get(k) ?? []));
  }

  // 5. Lines, holds, history.
  await tx.orderItem.createMany({
    data: priced.items.map((i) => ({
      orderId: order.id,
      productId: i.productId,
      productName: i.productName,
      imageKey: i.imageKey,
      isLivestock: i.isLivestock,
      unitPriceCents: i.unitCents,
      quantity: i.qty,
      lineTotalCents: i.unitCents * i.qty,
      ...(i.kind === "specimen"
        ? { specimenId: i.specimenId, specimenCode: i.code }
        : { variantId: i.variantId, variantName: i.variantName, sku: i.sku, preOrder: i.preOrder }),
    })),
  });
  if (taken.length)
    await tx.stockReservation.createMany({
      data: taken.map((t) => ({ orderId: order.id, inventoryItemId: t.id, quantity: t.qty, status: "ACTIVE" as const, expiresAt: holdEndsAt })),
    });
  if (corals.length)
    await tx.inventoryMovement.createMany({
      data: corals.map((c) => ({
        specimenId: c.specimenId,
        type: "STATUS_CHANGE" as const,
        quantityDelta: 0,
        fromStatus: "AVAILABLE" as const,
        toStatus: "RESERVED" as const,
        orderId: order.id,
        reason: `Held for order ${number}`,
      })),
    });
  await tx.orderStatusHistory.create({ data: { orderId: order.id, field: "ORDER", toValue: "PENDING_PAYMENT", actorType: "CUSTOMER", note: "Order placed" } });
  await tx.auditLog.create({
    data: {
      actorType: "CUSTOMER",
      action: "order.placed",
      entityType: "order",
      entityId: order.id,
      after: {
        number,
        totalCents: priced.totalCents,
        lines: priced.items.length,
        discountCents: priced.discountCents,
        memberCode: member && priced.discountCents > 0 ? member.code : null,
      },
      ip,
    },
  });
  return { replay: false, orderId: order.id, number, totalCents: priced.totalCents, memberDiscount: memberDiscountOf(order) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The answer for a repeated idempotency key: the first request's order, without a new access token (the first
 * response set the cookie; issuing another would replace a token the shopper may already hold). Waits briefly when
 * the first request is still starting the payment. Null when there is no such order. A different request under the
 * same key (another bag, time, email or address) is refused, never answered with the first order.
 */
async function replay(key: string, hash: string): Promise<PlaceOrderResult | null> {
  for (let waited = 0; ; waited += 250) {
    const o = await prisma.order.findUnique({
      where: { idempotencyKey: key },
      select: {
        number: true,
        status: true,
        reservationExpiresAt: true,
        requestHash: true,
        totalCents: true,
        discountCents: true,
        memberRatePercent: true,
        payments: { where: { checkoutUrl: { not: null } }, orderBy: { createdAt: "desc" }, take: 1, select: { checkoutUrl: true } },
      },
    });
    if (!o) return null;
    if (o.requestHash !== hash) return { ok: false, error: BAG_CHANGED, code: "BAG_CHANGED" };
    if (o.status === "CANCELLED") return { ok: false, error: PAYMENT_FAILED };
    if (o.status === "CONFIRMED" || o.status === "COMPLETED") return { ok: false, error: ALREADY_PAID, code: "ALREADY_PAID" };
    if (o.status !== "PENDING_PAYMENT") return { ok: false, error: CHECKOUT_ENDED, code: "CHECKOUT_ENDED" };
    const url = o.payments[0]?.checkoutUrl;
    if (url && o.reservationExpiresAt)
      return {
        ok: true,
        number: o.number,
        checkoutUrl: url,
        holdEndsAt: o.reservationExpiresAt,
        totalCents: o.totalCents,
        memberDiscount: memberDiscountOf(o),
        accessToken: null,
      };
    if (waited >= REPLAY_WAIT_MS) return { ok: false, error: STILL_STARTING, code: "STILL_STARTING" };
    await sleep(250);
  }
}

/**
 * Places an order: checks the details, then in one transaction prices every line from the database and holds
 * every coral and every unit of stock (or nothing), then, after the commit, starts the HitPay payment.
 *
 * - A line that can't be had is named in the refusal (`gone`), and nothing is kept.
 * - The same idempotency key with the same request returns the same order (accessToken null on the repeat); a
 *   different request under that key is refused with code BAG_CHANGED.
 * - With no HitPay key configured it refuses before holding anything. If HitPay can't be reached or recording the
 *   payment fails, the order is cancelled and its hold released (or left to expire), and the shopper
 *   is told nothing was charged.
 * - The access token goes back once, for the cookie; only its SHA-256 is stored.
 */
export async function placeOrder(input: unknown, ctx: { ip: string; origin: string; allowCodeCheck?: () => Promise<boolean> }): Promise<PlaceOrderResult> {
  try {
    const now = new Date();
    const parsed = parse(inputSchema, input);
    // A repeat is answered before any time-based check: a lost response retried after the window closed (or after
    // midnight) still gets its order.
    const hash = requestHash(parsed);
    const repeated = await replay(parsed.idempotencyKey, hash);
    if (repeated) return repeated;
    // Only a request that will really check a member code uses up a check (the action's member-code limit): a
    // repeat answered above checks none, so Pay again after a lost answer is never refused for too many attempts.
    if (memberCodeOf(parsed) && ctx.allowCodeCheck && !(await ctx.allowCodeCheck())) return { ok: false, error: MEMBER_CODE_TOO_MANY, code: "TOO_MANY" };
    const shop = await getStoreDetails();
    const d = checkDetails(parsed, now, await collectionOutlet(parsed), shop.deliverySlots);

    // Fail closed before holding anything: no order number used, nothing reserved, no cancelled order left behind.
    if (!env.HITPAY_API_KEY) {
      console.error("[checkout] the payment could not start: HitPay is not configured (HITPAY_API_KEY is missing)");
      return { ok: false, error: PAYMENT_FAILED };
    }

    const holdEndsAt = new Date(now.getTime() + env.HOLD_MINUTES * 60_000);
    const token = randomBytes(32).toString("base64url");
    let placed: Reserved;
    try {
      placed = await withDeadlockRetry(() => prisma.$transaction((tx) => reserve(tx, d, now, holdEndsAt, { token: sha256(token), request: hash }, ctx.ip), TX));
    } catch (e) {
      if (!isKeyClash(e)) throw e;
      placed = { replay: true };
    }
    if (placed.replay) return (await replay(d.idempotencyKey, hash)) ?? { ok: false, error: PAYMENT_FAILED };
    return await startPayment(placed, d, holdEndsAt, token, ctx.origin);
  } catch (e) {
    if (e instanceof GoneRefusal) return { ok: false, error: e.message, gone: e.gone };
    // Before the generic Refusal (it is one): the page shows these words under the Member code field.
    if (e instanceof MemberCodeRefusal) return { ok: false, error: e.message, code: "MEMBER_CODE" };
    if (e instanceof Refusal) return { ok: false, error: e.message };
    throw e;
  }
}

/** Logs a checkout failure by order number and error name only: never the shopper's details, the key or HitPay's reply. */
const logFailure = (number: string, what: string, e: unknown) =>
  console.error(`[checkout] ${number}: ${what}: ${e instanceof PaymentStartError ? e.message : e instanceof Error ? e.name : "unknown error"}`);

/**
 * Ends the hold at once after a failure past the commit. If even that fails (the database is down), the hold
 * simply runs out: the worker's expiry sweep releases it. Task 5: that sweep must select orders by
 * `reservationExpiresAt` and status alone, never by joining Payment, because an order can be left here with no
 * Payment row at all.
 */
async function releaseAfterFailure(number: string): Promise<void> {
  try {
    await releaseOrder(number, "Payment couldn't start", { type: "SYSTEM" }, { status: "CANCELLED" });
  } catch (e) {
    logFailure(number, "releasing the hold failed; it will expire", e);
  }
}

/**
 * After the commit: starts the HitPay payment and records it. Any failure here ends in the payment-failed
 * refusal (nothing was charged: the shopper never reached HitPay's page), never in a raw error.
 */
async function startPayment(
  placed: { orderId: string; number: string; totalCents: number; memberDiscount: MemberDiscountView | null },
  d: Details,
  holdEndsAt: Date,
  token: string,
  origin: string,
): Promise<PlaceOrderResult> {
  const { orderId, number, totalCents, memberDiscount } = placed;
  // HitPay's page closes a little before the hold ends, so a payment can't start in the hold's last moments.
  const pageEndsAt = paymentPageEndsAt(holdEndsAt, env.HOLD_MINUTES * 60);
  let payment: { id: string; url: string };
  try {
    payment = await createPaymentRequest({
      amountCents: totalCents,
      email: d.email,
      name: d.name,
      orderNumber: number,
      redirectUrl: `${origin.replace(/\/+$/, "")}/checkout/return?order=${encodeURIComponent(number)}`,
      expiresAt: pageEndsAt,
    });
  } catch (e) {
    logFailure(number, "the payment could not start", e);
    await releaseAfterFailure(number);
    return { ok: false, error: PAYMENT_FAILED };
  }

  let stillHeld: boolean;
  try {
    // The order row first (the same order as the webhook and releaseOrder), then the payment it started.
    // The Payment row is always stored, so a webhook for this request can still find its order.
    stillHeld = await prisma.$transaction(async (tx) => {
      const moved = await tx.order.updateMany({
        where: { id: orderId, status: "PENDING_PAYMENT", paymentStatus: "UNPAID" },
        data: { paymentStatus: "PENDING" },
      });
      if (moved.count)
        await tx.orderStatusHistory.create({
          data: { orderId, field: "PAYMENT", fromValue: "UNPAID", toValue: "PENDING", actorType: "SYSTEM", note: "Payment started" },
        });
      await tx.payment.create({
        data: {
          orderId,
          providerPaymentRequestId: payment.id,
          amountCents: totalCents,
          currency: "SGD",
          status: moved.count ? "PENDING" : "EXPIRED",
          checkoutUrl: payment.url,
          expiresAt: pageEndsAt,
        },
      });
      return moved.count === 1;
    });
  } catch (e) {
    // HitPay has a request the shop can't link to the order, and the shopper never saw its page. End the hold.
    logFailure(number, "the payment could not be recorded", e);
    await releaseAfterFailure(number);
    return { ok: false, error: PAYMENT_FAILED };
  }
  // The hold ended while HitPay was answering (only possible with a very short hold).
  if (!stillHeld) return { ok: false, error: CHECKOUT_ENDED, code: "CHECKOUT_ENDED" };
  return { ok: true, number, checkoutUrl: payment.url, holdEndsAt, totalCents, memberDiscount, accessToken: token };
}

// ── Releasing ──

export type ReleaseActor = { type: ActorType; userId?: string };

/**
 * Ends an unpaid order's hold: its corals go back to AVAILABLE, its stock reservations are released and its open
 * payment is closed (EXPIRED). Shared by placeOrder (payment couldn't start: CANCELLED), the shopper's cancel
 * (CANCELLED) and the worker (hold expired: EXPIRED, the default).
 *
 * It acts only while the order is PENDING_PAYMENT and not PAID, decided on the locked order row, so against the
 * payment webhook exactly one of "paid" and "released" wins. A second call is a no-op ({ released: false }).
 * It succeeds on archived sizes and species: a customer's hold is never stranded.
 *
 * `inTransaction` (staff cancelling from the admin, Phase 6) runs last, in the same transaction and still under the
 * order row lock, with the order as it was locked; whatever it throws rolls the whole release back.
 */
export async function releaseOrder(
  orderNumber: string,
  reason: string,
  actor: ReleaseActor,
  opts: { status?: "EXPIRED" | "CANCELLED"; inTransaction?: (tx: Tx, order: { id: string; paymentStatus: string }) => Promise<void> } = {},
): Promise<{ released: boolean }> {
  const to = opts.status ?? "EXPIRED";
  const userId = actor.type === "USER" ? (actor.userId ?? null) : null;
  return withDeadlockRetry(() =>
    prisma.$transaction(async (tx) => {
      // 0. The order row first: whoever holds it decides, and a released or paid order is left alone.
      const [o] = await tx.$queryRaw<{ id: string; status: string; paymentStatus: string }[]>`
        SELECT id, "status"::text AS status, "paymentStatus"::text AS "paymentStatus" FROM "Order" WHERE number = ${orderNumber} FOR UPDATE`;
      if (!o || o.status !== "PENDING_PAYMENT" || o.paymentStatus === "PAID") return { released: false };
      // The payment window closes with the hold: EXPIRED always on an expired order, and on a cancelled one whose
      // payment had started (PENDING). A cancelled order that never reached HitPay keeps UNPAID.
      const closePayment = to === "EXPIRED" || o.paymentStatus === "PENDING";
      const ended = await tx.order.updateMany({
        where: { id: o.id, status: "PENDING_PAYMENT", paymentStatus: { not: "PAID" } },
        // The visitor's limiter key was only for the open-hold limit: it goes with the hold (re-review N3).
        data: { status: to, placedIpKey: null, ...(closePayment ? { paymentStatus: "EXPIRED" as const } : {}) },
      });
      if (ended.count !== 1) return { released: false };

      // 1. Product share locks, ascending, through the order's lines.
      await tx.$queryRaw`
        SELECT p.id FROM "Product" p WHERE p.id IN (SELECT "productId" FROM "OrderItem" WHERE "orderId" = ${o.id})
        ORDER BY p.id FOR SHARE OF p`;

      // 2. Stock, ascending id. A reservation is released once (ACTIVE -> RELEASED) and only then given back;
      //    its rows are only ever changed under this order's row lock (here and in the webhook).
      const holds = (await tx.stockReservation.findMany({ where: { orderId: o.id, status: "ACTIVE" } })).sort(
        (a, b) => ascending(a.inventoryItemId, b.inventoryItemId) || ascending(a.id, b.id),
      );
      const now = new Date();
      for (const h of holds) {
        const flipped = await tx.stockReservation.updateMany({ where: { id: h.id, status: "ACTIVE" }, data: { status: "RELEASED", resolvedAt: now } });
        if (!flipped.count) continue;
        const back = await tx.$executeRaw`
          UPDATE "InventoryItem" SET "reserved" = "reserved" - ${h.quantity}, "updatedAt" = (now() AT TIME ZONE 'UTC')
          WHERE id = ${h.inventoryItemId} AND "reserved" >= ${h.quantity}`;
        if (back !== 1) throw new Error(`Stock reservation ${h.id} is more than the stock row holds`);
      }

      // 3. Corals, ascending id: back to AVAILABLE only if still held for this order.
      const lines = await tx.orderItem.findMany({ where: { orderId: o.id, specimenId: { not: null } }, select: { specimenId: true } });
      for (const specimenId of lines.map((l) => l.specimenId!).sort(ascending)) {
        const back = await tx.$queryRaw<{ id: string }[]>`
          UPDATE "Specimen" SET "status" = 'AVAILABLE', "reservedOrderId" = NULL, "reservedUntil" = NULL, "updatedAt" = (now() AT TIME ZONE 'UTC')
          WHERE id = ${specimenId} AND "reservedOrderId" = ${o.id} AND "status" = 'RESERVED'
          RETURNING id`;
        if (back.length)
          await tx.inventoryMovement.create({
            data: { specimenId, type: "STATUS_CHANGE", quantityDelta: 0, fromStatus: "RESERVED", toStatus: "AVAILABLE", orderId: o.id, reason, userId },
          });
      }

      // 4. History; a payment left open ends with the hold, expired or cancelled (the schema has no CANCELLED payment
      //    state: EXPIRED means "can no longer be paid"). A late "completed" webhook still finds the order through
      //    the Payment row's request id and takes the late-payment path.
      await tx.orderStatusHistory.create({
        data: { orderId: o.id, field: "ORDER", fromValue: "PENDING_PAYMENT", toValue: to, actorType: actor.type, userId, note: reason },
      });
      if (closePayment && o.paymentStatus !== "EXPIRED")
        await tx.orderStatusHistory.create({
          data: { orderId: o.id, field: "PAYMENT", fromValue: o.paymentStatus, toValue: "EXPIRED", actorType: actor.type, userId, note: reason },
        });
      await tx.payment.updateMany({ where: { orderId: o.id, status: { in: ["CREATED", "PENDING"] } }, data: { status: "EXPIRED" } });
      if (opts.inTransaction) await opts.inTransaction(tx, { id: o.id, paymentStatus: o.paymentStatus });
      return { released: true };
    }, TX),
  );
}

// ── The order cookie ──

/** `cf_order` = `<order number>.<token>`: HttpOnly, SameSite=Lax, Secure as `orderCookieSecure` decides (https, or production off this machine), Path=/, 7 days. */
export const ORDER_COOKIE = "cf_order";
export const ORDER_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;

export const orderCookieValue = (number: string, token: string) => `${number}.${token}`;

export function parseOrderCookie(value: string | null | undefined): { number: string; token: string } | null {
  if (!value) return null;
  const i = value.indexOf(".");
  const number = value.slice(0, i);
  const token = value.slice(i + 1);
  return i > 0 && /^CF-\d{5,9}$/.test(number) && /^[A-Za-z0-9_-]{43}$/.test(token) ? { number, token } : null;
}

/** Equal hex hashes, compared in constant time (both are SHA-256 hex, so the lengths match unless one is missing). */
function sameHash(a: string, b: string | null): boolean {
  if (!b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/**
 * The order a `cf_order` cookie opens, or null. The order is found by the number in the cookie; the SHA-256 of the
 * cookie's token must equal its `accessTokenHash` (compared in constant time), and the link works for 7 days from
 * the order. With `number`, the cookie must be for that order (a page address never chooses the order by itself).
 */
export async function orderFromAccessCookie(value: string | null | undefined, number?: string): Promise<{ id: string; number: string } | null> {
  const c = parseOrderCookie(value);
  if (!c || (number !== undefined && number !== c.number)) return null;
  const o = await prisma.order.findUnique({ where: { number: c.number }, select: { id: true, number: true, createdAt: true, accessTokenHash: true } });
  if (!o || !sameHash(sha256(c.token), o.accessTokenHash) || o.createdAt.getTime() < Date.now() - ORDER_COOKIE_MAX_AGE * 1000) return null;
  return { id: o.id, number: o.number };
}

/**
 * A new access token for an order, for a repeated checkout request (same idempotency key, same bag) from a browser
 * that holds no working cookie for it: the first answer was lost on the way, so its cookie never arrived. Only the
 * page that made the key can repeat it, so this can't hand an order to anyone else. Returns the token, or null for
 * an order that is no longer waiting for payment.
 */
export async function reissueAccessToken(number: string): Promise<string | null> {
  const token = randomBytes(32).toString("base64url");
  const r = await prisma.order.updateMany({
    where: { number, status: "PENDING_PAYMENT", paymentStatus: { not: "PAID" } },
    data: { accessTokenHash: sha256(token) },
  });
  return r.count === 1 ? token : null;
}
