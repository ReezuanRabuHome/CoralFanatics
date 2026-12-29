import "server-only";
import type { ActorType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { ascending } from "@/modules/checkout/service";
import { storeAddress, storeHoursLines } from "@/lib/stores";
import { toOutlet } from "@/modules/outlets/read";
import { refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { allows, NO_VIEW, NOT_FOUND, orderNumber, paidOf, refundableOf, refundedOf, takenOf } from "./common";
import {
  cancelPermission,
  LEFT_THE_SHOP,
  nextFulfilment,
  OPEN_FULFILMENT,
  type FulfilmentMethod,
  type FulfilmentStatus,
  type OrderStatus,
  type PaymentStatus,
} from "./fulfilment";
import { ORDER_TABS, runsSoonestFirst, type OrderQuery, type OrderTab } from "./query";

/**
 * The read side of orders (Phase 6 spec, Goals 1 and 2, Decision 5): the list with its saved tabs, and one order's
 * detail with what the viewer may do. The export (export.ts) reads the same list, so it always matches.
 * Staff see a customer's name and phone, not the email (Deliverable 6 §10).
 */

// ── The list ──

/** Midnight UTC of the Singapore day: the form a DATE column (scheduledDate) holds that day in. */
const dateOf = (sgDayText: string) => new Date(`${sgDayText}T00:00:00Z`);

const OPEN_PAID: Prisma.OrderWhereInput = {
  status: "CONFIRMED",
  paymentStatus: { in: ["PAID", "PARTIALLY_REFUNDED"] },
  fulfilmentStatus: { in: [...OPEN_FULFILMENT] },
};
/** Waiting for a pre-order item: paid and open, the item not marked arrived yet (pre-order design). */
const WAITING_FOR_PRE_ORDER: Prisma.OrderWhereInput = { ...OPEN_PAID, hasPreOrder: true, preOrderArrivedAt: null };
/** Paid orders still to hand over, except those still waiting for a pre-order item (they have their own tab). */
const TO_FULFIL: Prisma.OrderWhereInput = { ...OPEN_PAID, NOT: { hasPreOrder: true, preOrderArrivedAt: null } };

/** Each saved tab (spec Decision 5). "Today" is the Singapore day. */
export function tabWhere(tab: OrderTab, now: Date): Prisma.OrderWhereInput {
  const today = dateOf(sgDay(now));
  switch (tab) {
    case "fulfil":
      return TO_FULFIL;
    case "collections-today":
      return { ...TO_FULFIL, fulfilmentMethod: "COLLECTION", scheduledDate: today };
    case "deliveries-today":
      return { ...TO_FULFIL, fulfilmentMethod: "DELIVERY", scheduledDate: today };
    case "pre-orders":
      return WAITING_FOR_PRE_ORDER;
    case "awaiting-payment":
      return { status: "PENDING_PAYMENT" };
    case "review":
      return { needsReview: true };
    case "all":
      return {};
  }
}

/** Placed more than `minutes` ago (the Overview counts its awaiting-payment line with the same rule). */
export const placedBefore = (minutes: number, now: Date): Prisma.OrderWhereInput => ({ createdAt: { lt: new Date(now.getTime() - minutes * 60_000) } });

const between = <T>(r: { from?: T; to?: T } | undefined) =>
  r ? { ...(r.from !== undefined ? { gte: r.from } : {}), ...(r.to !== undefined ? { lte: r.to } : {}) } : undefined;

/** The column filters. Email is only searched for those who may see it. */
function filterWhere(q: OrderQuery, viewFull: boolean, now: Date): Prisma.OrderWhereInput[] {
  const and: Prisma.OrderWhereInput[] = [];
  const text = q.q?.trim();
  if (text) {
    const like = { contains: text, mode: "insensitive" as const };
    and.push({ OR: [{ number: like }, { contactName: like }, { contactPhone: like }, ...(viewFull ? [{ contactEmail: like }] : [])] });
  }
  if (q.payment?.length) and.push({ paymentStatus: { in: q.payment } });
  if (q.fulfilment?.length) and.push({ fulfilmentStatus: { in: q.fulfilment } });
  if (q.method?.length) and.push({ fulfilmentMethod: { in: q.method } });
  if (q.outletIds?.length) {
    const at = { in: q.outletIds };
    and.push({
      OR: [
        { collectionOutletId: at },
        {
          fulfilmentMethod: "DELIVERY",
          // Only holds still in force or used by the sale: a released hold never took stock from that outlet (review M6).
          OR: [
            { reservations: { some: { status: { in: ["ACTIVE", "CONSUMED"] }, inventoryItem: { outletId: at } } } },
            { items: { some: { specimen: { outletId: at } } } },
          ],
        },
      ],
    });
  }
  if (q.placed) and.push({ createdAt: between(q.placed) });
  if (q.scheduled)
    and.push({
      scheduledDate: between({
        from: q.scheduled.from ? dateOf(sgDay(q.scheduled.from)) : undefined,
        to: q.scheduled.to ? dateOf(sgDay(q.scheduled.to)) : undefined,
      }),
    });
  if (q.total) and.push({ totalCents: between(q.total) });
  if (q.waiting) and.push(placedBefore(q.waiting, now));
  return and;
}

function orderBy(q: OrderQuery): Prisma.OrderOrderByWithRelationInput[] {
  if (!q.sort)
    return runsSoonestFirst(q.tab)
      ? [{ scheduledDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { number: "asc" }]
      : [{ createdAt: "desc" }, { number: "desc" }];
  const d = q.sort.dir;
  const by: Record<NonNullable<OrderQuery["sort"]>["key"], Prisma.OrderOrderByWithRelationInput> = {
    number: { number: d },
    placed: { createdAt: d },
    customer: { contactName: d },
    total: { totalCents: d },
    payment: { paymentStatus: d },
    fulfilment: { fulfilmentStatus: d },
    method: { fulfilmentMethod: d },
    scheduled: { scheduledDate: { sort: d, nulls: "last" } },
  };
  return q.sort.key === "number" ? [by.number] : [by[q.sort.key], { number: "asc" }];
}

export type OrderRow = {
  number: string;
  placedAt: Date;
  status: OrderStatus;
  customerName: string;
  /** Null for those who may not see customer emails (Staff: name and phone only). */
  email: string | null;
  phone: string | null;
  itemCount: number;
  imageKey: string | null;
  totalCents: number;
  /** Every discount on the order (today only a member's); 0 without one. */
  discountCents: number;
  /** The member code the order used, as it was then; null without one. */
  memberCode: string | null;
  paymentStatus: PaymentStatus;
  fulfilmentStatus: FulfilmentStatus;
  method: FulfilmentMethod;
  /** Where a collection is collected (the outlet's name); null for delivery. */
  collectionOutlet: string | null;
  /** A Singapore day, YYYY-MM-DD. */
  scheduledDate: string | null;
  scheduledWindow: string | null;
  needsReview: boolean;
  reviewReason: string | null;
};

export type OrderList = { orders: OrderRow[]; counts: Record<OrderTab, number> };

/** The most rows the list shows on one page; the page links Previous and Next (`skip`, `take`). */
export const ORDERS_PAGE_SIZE = 200;

/**
 * The orders list and the counts of every tab under the same filters (the page and the export read this).
 * `skip`/`take` page the rows; the counts always cover the whole filtered tab.
 */
export function listOrders(actor: Actor, query: OrderQuery, opts: { now?: Date; skip?: number; take?: number } = {}): Promise<Result<OrderList>> {
  return run(async () => {
    await requireCan(actor, "orders.view", NO_VIEW);
    const may = await allows(actor);
    const viewFull = may("customers.viewFull");
    const now = opts.now ?? new Date();
    const filters = filterWhere(query, viewFull, now);
    const [found, ...counts] = await Promise.all([
      prisma.order.findMany({
        where: { AND: [tabWhere(query.tab, now), ...filters] },
        orderBy: orderBy(query),
        ...(opts.skip ? { skip: opts.skip } : {}),
        ...(opts.take !== undefined ? { take: opts.take } : {}),
        include: {
          items: { select: { quantity: true, imageKey: true, specimenCode: true, productName: true } },
          collectionOutlet: { select: { name: true } },
        },
      }),
      ...ORDER_TABS.map((t) => prisma.order.count({ where: { AND: [tabWhere(t, now), ...filters] } })),
    ]);
    return {
      counts: Object.fromEntries(ORDER_TABS.map((t, i) => [t, counts[i]!])) as Record<OrderTab, number>,
      orders: found.map((o) => {
        // The thumbnail: the first coral by ID, else the first product by name (the order the emails list them in).
        const first = [...o.items]
          .sort(
            (a, b) =>
              Number(!a.specimenCode) - Number(!b.specimenCode) ||
              ascending(a.specimenCode ?? "", b.specimenCode ?? "") ||
              ascending(a.productName, b.productName),
          )
          .find((i) => i.imageKey);
        return {
          number: o.number,
          placedAt: o.createdAt,
          status: o.status,
          customerName: o.contactName,
          email: viewFull ? o.contactEmail : null,
          phone: o.contactPhone,
          itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
          imageKey: first?.imageKey ?? null,
          totalCents: o.totalCents,
          discountCents: o.discountCents,
          memberCode: o.memberCode,
          paymentStatus: o.paymentStatus,
          fulfilmentStatus: o.fulfilmentStatus,
          method: o.fulfilmentMethod,
          collectionOutlet: o.collectionOutlet?.name ?? null,
          scheduledDate: o.scheduledDate ? o.scheduledDate.toISOString().slice(0, 10) : null,
          scheduledWindow: o.scheduledWindow,
          needsReview: o.needsReview,
          reviewReason: o.reviewReason,
        };
      }),
    };
  });
}

// ── The detail ──

const ACTOR_WORD: Record<ActorType, string> = { SYSTEM: "System", WEBHOOK: "HitPay", CUSTOMER: "Customer", USER: "Staff" };
const FIELD_RANK = { ORDER: 0, PAYMENT: 1, FULFILMENT: 2 } as const;

/** One order as the detail page shows it, with what this viewer may do with it. */
export function getOrder(actor: Actor, number: string) {
  return run(async () => {
    await requireCan(actor, "orders.view", NO_VIEW);
    const may = await allows(actor);
    // Staff see the customer's name and phone and the delivery address (they fulfil deliveries); the email needs customers.viewFull.
    const viewFull = may("customers.viewFull");
    const parsed = orderNumber.safeParse(number);
    if (!parsed.success) refuse(NOT_FOUND);
    const o =
      (await prisma.order.findUnique({
        where: { number: parsed.data! },
        include: {
          items: { include: { specimen: { select: { outlet: { select: { id: true, name: true } } } } } },
          collectionOutlet: true,
          // Where each counted line's units were held or taken (one reservation per stock row: a line can span outlets).
          reservations: {
            where: { status: { in: ["ACTIVE", "CONSUMED"] } },
            select: { quantity: true, inventoryItem: { select: { variantId: true, outlet: { select: { id: true, name: true } } } } },
          },
          payments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          history: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          notes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          movesDone: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          customer: { select: { id: true, anonymisedAt: true } },
        },
      })) ?? refuse(NOT_FOUND);
    const userIds = [
      ...new Set([...o.history.flatMap((h) => (h.userId ? [h.userId] : [])), ...o.notes.map((n) => n.userId), ...o.movesDone.map((m) => m.userId)]),
    ];
    const names = new Map(
      userIds.length ? (await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : [],
    );
    // At what each payment took (HitPay's amount when the webhook recorded it), as refunds and reports count it.
    const money = o.payments.filter((p) => p.status === "COMPLETED" || p.status === "REFUNDED").map((p) => ({ ...p, amountCents: takenOf(p) }));
    const refundableCents = refundableOf(money);
    const nextStep = nextFulfilment(o.fulfilmentMethod, o.fulfilmentStatus);
    const paidOpen = o.status === "CONFIRMED" && (o.paymentStatus === "PAID" || o.paymentStatus === "PARTIALLY_REFUNDED");
    const waitingForPreOrder = paidOpen && o.hasPreOrder && !o.preOrderArrivedAt;
    const sold = o.status === "CONFIRMED" || o.status === "COMPLETED";
    const closed = o.status === "CANCELLED" || o.status === "EXPIRED";
    const items = [...o.items].sort(
      (a, b) =>
        Number(!a.specimenCode) - Number(!b.specimenCode) ||
        ascending(a.specimenCode ?? "", b.specimenCode ?? "") ||
        ascending(a.productName, b.productName) ||
        ascending(a.variantName ?? "", b.variantName ?? ""),
    );
    // Where each line is (outlets design, decision 5): a coral where it is now; a counted line where its units were
    // held or taken, per outlet. A collection lists what staff must bring to its outlet, while it is still to collect.
    const heldAt = (i: (typeof items)[number]): { outletId: string; outlet: string; quantity: number }[] => {
      if (i.specimen) return [{ outletId: i.specimen.outlet.id, outlet: i.specimen.outlet.name, quantity: 1 }];
      const at = new Map<string, { outletId: string; outlet: string; quantity: number }>();
      for (const r of o.reservations.filter((x) => x.inventoryItem.variantId === i.variantId)) {
        const e = at.get(r.inventoryItem.outlet.id) ?? { outletId: r.inventoryItem.outlet.id, outlet: r.inventoryItem.outlet.name, quantity: 0 };
        at.set(e.outletId, { ...e, quantity: e.quantity + r.quantity });
      }
      return [...at.values()].sort((a, b) => ascending(a.outlet, b.outlet));
    };
    const toCollect = o.fulfilmentMethod === "COLLECTION" && !closed && !["COLLECTED", "CANCELLED"].includes(o.fulfilmentStatus) && o.collectionOutlet;
    const moves = toCollect
      ? items.flatMap((i) =>
          heldAt(i)
            .filter((h) => h.outletId !== o.collectionOutletId)
            .map((h) =>
              i.specimenCode
                ? `Move ${i.specimenCode} from ${h.outlet} to ${o.collectionOutlet!.name}`
                : `Move ${h.quantity} × ${i.productName}${i.variantName ? ` (${i.variantName})` : ""} from ${h.outlet} to ${o.collectionOutlet!.name}`,
            ),
        )
      : [];
    return {
      order: {
        number: o.number,
        placedAt: o.createdAt,
        status: o.status,
        paymentStatus: o.paymentStatus,
        fulfilmentStatus: o.fulfilmentStatus,
        method: o.fulfilmentMethod,
        scheduledDate: o.scheduledDate ? o.scheduledDate.toISOString().slice(0, 10) : null,
        scheduledWindow: o.scheduledWindow,
        needsReview: o.needsReview,
        reviewReason: o.reviewReason,
        customerNote: o.customerNote,
        /** Holds a pre-order line; `arrivedAt` is null while the order waits for it (pre-order design). */
        preOrder: o.hasPreOrder ? { arrivedAt: o.preOrderArrivedAt } : null,
        customer: {
          id: o.customer.id,
          name: o.contactName,
          email: viewFull ? o.contactEmail : null,
          phone: o.contactPhone,
          anonymised: !!o.customer.anonymisedAt,
        },
        // Everyone who sees orders sees the delivery: Staff deliver it.
        delivery:
          o.fulfilmentMethod === "DELIVERY"
            ? {
                recipient: o.deliveryRecipient,
                phone: o.deliveryPhone,
                postalCode: o.deliveryPostalCode,
                block: o.deliveryBlock,
                street: o.deliveryStreet,
                building: o.deliveryBuilding,
                unit: o.deliveryUnit,
              }
            : null,
        items: items.map((i) => ({
          /** The size (variant) id of a counted line: what cancelOrder's keepOffShelf takes. Null for a coral. */
          variantId: i.specimenCode ? null : i.variantId,
          title: i.productName,
          code: i.specimenCode,
          size: i.specimenCode ? null : i.variantName,
          sku: i.sku,
          imageKey: i.imageKey,
          isLivestock: i.isLivestock,
          quantity: i.quantity,
          unitCents: i.unitPriceCents,
          lineCents: i.lineTotalCents,
          preOrder: i.preOrder,
          heldAt: heldAt(i).map(({ outlet, quantity }) => ({ outlet, quantity })),
        })),
        /** The outlet a collection is collected from, with its address and hours; null for delivery. */
        collectFrom: o.collectionOutlet
          ? { name: o.collectionOutlet.name, address: storeAddress(toOutlet(o.collectionOutlet)), hours: storeHoursLines(toOutlet(o.collectionOutlet)) }
          : null,
        /** "Move CF-SPS-0142 from Yishun to Changi Road": what staff bring to the collection outlet before it is collected. */
        moves,
        /** Moves staff ticked as done ("Moved"), with who: still listed on the order, gone from the packing slip's to-do. */
        movesDone: o.movesDone.filter((m) => moves.includes(m.move)).map((m) => ({ move: m.move, by: names.get(m.userId) ?? ACTOR_WORD.USER })),
        subtotalCents: o.subtotalCents,
        deliveryFeeCents: o.deliveryFeeCents,
        discountCents: o.discountCents,
        /**
         * The membership whose code the order used, as the order's snapshot holds it (memberships design, "On the
         * order"): the code and rate then, never the membership as it is now. Null without a code.
         */
        member:
          o.membershipId && o.memberCode && o.memberRatePercent !== null ? { id: o.membershipId, code: o.memberCode, ratePercent: o.memberRatePercent } : null,
        totalCents: o.totalCents,
        payments: o.payments.map((p) => ({
          status: p.status,
          method: p.method,
          amountCents: takenOf(p),
          refundedCents: p.refundedCents,
          paidAt: p.paidAt,
          reference: p.providerPaymentId,
          requestId: p.providerPaymentRequestId,
        })),
        paidCents: paidOf(money),
        refundedCents: refundedOf(money),
        refundableCents,
        /**
         * "Paid twice": what was paid over the order total and not yet refunded, on a sold order with more than one
         * payment or a paid total over the order total (0 otherwise). "Refunded the extra payment" refunds exactly this.
         */
        extraCents: sold && (money.length > 1 || paidOf(money) > o.totalCents) ? Math.max(0, refundableCents - o.totalCents) : 0,
        timeline: [...o.history]
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || FIELD_RANK[a.field] - FIELD_RANK[b.field])
          .map((h) => ({
            at: h.createdAt,
            field: h.field,
            from: h.fromValue,
            to: h.toValue,
            by: h.userId ? (names.get(h.userId) ?? ACTOR_WORD.USER) : ACTOR_WORD[h.actorType],
            note: h.note,
          })),
        notes: o.notes.map((n) => ({ id: n.id, body: n.body, by: names.get(n.userId) ?? ACTOR_WORD.USER, at: n.createdAt })),
        nextStep,
        can: {
          advance:
            may("orders.fulfil") &&
            !!nextStep &&
            sold &&
            !o.needsReview &&
            !waitingForPreOrder &&
            (o.paymentStatus === "PAID" || o.paymentStatus === "PARTIALLY_REFUNDED"),
          markArrived: may("orders.fulfil") && waitingForPreOrder && !o.needsReview,
          setDay: may("orders.fulfil") && sold && o.hasPreOrder && !!o.preOrderArrivedAt && !o.needsReview && !LEFT_THE_SHOP.includes(o.fulfilmentStatus),
          cancel: !closed && may(cancelPermission(o.paymentStatus, { moneyTaken: money.length > 0, needsReview: o.needsReview })),
          // Not while the order still awaits payment: that money is settled through Needs review.
          refund: may("orders.refund") && refundableCents > 0 && o.status !== "PENDING_PAYMENT",
          resolveReview: may("orders.refund") && o.needsReview,
          addNote: may("orders.fulfil"),
        },
      },
    };
  });
}

export type OrderDetail = Extract<Awaited<ReturnType<typeof getOrder>>, { ok: true }>["order"];
