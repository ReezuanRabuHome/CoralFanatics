import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { orderEmailPayload, type OrderEmailPayload } from "@/modules/checkout/order-email";
import { ascending } from "@/modules/checkout/service";
import { isValidRecipient } from "@/modules/email/transport";
import { storeAddress, storeHoursLines, storeSummary } from "@/lib/stores";
import { toOutlet } from "@/modules/outlets/read";

/**
 * Order emails read from the database, inside the transaction that causes them (the payment webhook and the orders
 * service both queue through here). The payload builder itself is pure, in checkout/order-email.ts, so the worker can
 * render without a database.
 */

type Tx = Prisma.TransactionClient;

/** The order as the emails show it, read inside this transaction (lines: corals first by code, then sizes by name). */
export async function emailPayload(tx: Tx, orderId: string, now: Date): Promise<OrderEmailPayload> {
  const full = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      items: {
        select: { productName: true, specimenCode: true, variantName: true, quantity: true, unitPriceCents: true, lineTotalCents: true, preOrder: true },
      },
    },
  });
  full.items.sort(
    (a, b) =>
      Number(!a.specimenCode) - Number(!b.specimenCode) ||
      ascending(a.specimenCode ?? "", b.specimenCode ?? "") ||
      ascending(a.productName, b.productName) ||
      ascending(a.variantName ?? "", b.variantName ?? ""),
  );
  const outlets = await tx.outlet.findMany({ where: { active: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  const at = full.collectionOutletId ? await tx.outlet.findUnique({ where: { id: full.collectionOutletId } }) : null;
  return {
    ...orderEmailPayload(full, now),
    outlets: outlets.map((o) => storeSummary(toOutlet(o))),
    ...(at && full.fulfilmentMethod === "COLLECTION"
      ? { collectFrom: { name: at.name, address: storeAddress(toOutlet(at)), hours: storeHoursLines(toOutlet(at)) } }
      : {}),
  };
}

/** Whether the order's customer can be emailed: not anonymised, and an address that is an email address. */
async function reachable(tx: Tx, o: { customerId: string; contactEmail: string }): Promise<boolean> {
  const c = await tx.customer.findUnique({ where: { id: o.customerId }, select: { anonymisedAt: true } });
  return !!c && !c.anonymisedAt && isValidRecipient(o.contactEmail);
}

/**
 * Queues a customer email in this transaction (the worker sends it), unless the customer can't be reached. The
 * customer's copy never carries the owner's review note. Returns whether it was queued.
 */
export async function queueCustomerEmail(
  tx: Tx,
  o: { id: string; customerId: string; contactEmail: string },
  template: string,
  extra: object = {},
): Promise<boolean> {
  if (!(await reachable(tx, o))) return false;
  const payload = await emailPayload(tx, o.id, new Date());
  await tx.emailOutbox.create({ data: { to: payload.customer.email, template, payload: { ...payload, reviewReason: null, ...extra } } });
  return true;
}
