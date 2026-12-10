import { prisma } from "@/lib/db";
import { ORDER_NEW_OWNER_TEMPLATE, type OrderEmailPayload } from "@/modules/checkout/order-email";
import { ANONYMISED_NAME, ANONYMISED_VALUE } from "@/modules/customers/anonymise";
import { isEmailTemplate, renderOutboxEmail } from "@/modules/email/templates";
import { SIGN_IN_ALERT_TEMPLATE } from "@/modules/email/account-email";
import { isValidRecipient, type EmailTransport } from "@/modules/email/transport";
import { getStoreDetails } from "@/modules/store-details/read";

/**
 * Sends the queued emails (Phase 5 spec, decision 8).
 *
 * Due PENDING rows are claimed in one statement with `FOR UPDATE SKIP LOCKED` (20 at a time), so two workers never
 * take the same row. The claim also pushes each row's `sendAfter` ten minutes ahead (a lease): the sends happen after
 * the claim has committed, not inside a transaction held open over the network, and if the process dies mid-send the
 * rows come due again after the lease instead of being lost. A send is at-least-once; the Resend transport passes the
 * row id as an idempotency key so a repeat can't deliver twice.
 *
 * A failure adds one to `attempts`, records the error's name and a short message, and tries again after 1, 5, 15 and
 * 60 minutes. The fifth failure marks the row FAILED. An address that isn't an email address, and a row that can't be
 * rendered, fail at once: retrying can't help.
 *
 * An email to the customer of an order whose customer was anonymised (PDPA, Phase 6) is never sent: the row is marked
 * CANCELLED and its address and payload are cut down to the order number, so nothing personal stays in a row that
 * won't go out. The shop's own email about such an order ("new order", "needs a look": a late payment to refund, say)
 * still goes to the shop, with the customer's details taken out of it and out of the stored row first; the order number,
 * amounts, items, the fulfilment method and date, and the review reason stay.
 */

export const OUTBOX_BATCH = 20;
export const MAX_ATTEMPTS = 5;
export const BACKOFF_MINUTES = [1, 5, 15, 60] as const;
const LEASE_MINUTES = 10;

type Claimed = { id: string; to: string; template: string; payload: unknown; attempts: number };

export type OutboxRun = { sent: number; failed: number; retrying: number; cancelled: number };

export const ANONYMISED_NOTE = "Customer anonymised; not sent";

/**
 * The shop's copy of an order email for an anonymised customer: the customer's name, email, phone, delivery address and
 * note are taken out; everything about the order itself stays.
 */
export function withoutCustomerDetails(p: OrderEmailPayload): OrderEmailPayload {
  const f = p.fulfilment;
  return {
    ...p,
    customer: { name: ANONYMISED_NAME, email: "", phone: null },
    customerNote: null,
    fulfilment:
      f?.method === "DELIVERY"
        ? {
            ...f,
            address: { recipient: "Address removed: the customer was anonymised", phone: null, postalCode: null, street: null, building: null, unit: null },
          }
        : f,
  };
}

/** The error's class and a short message, with no stack and no long text. Transports never put secrets in either. */
const describe = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : "unknown error").replace(/\s+/g, " ").slice(0, 200);

export async function sendDueEmails(now: Date, transport: EmailTransport): Promise<OutboxRun> {
  const lease = new Date(now.getTime() + LEASE_MINUTES * 60_000);
  const rows = await prisma.$queryRaw<Claimed[]>`
    UPDATE "EmailOutbox" SET "sendAfter" = ${lease}
    WHERE id IN (
      SELECT id FROM "EmailOutbox"
      WHERE status = 'PENDING' AND "sendAfter" <= ${now}
      ORDER BY "sendAfter", id LIMIT ${OUTBOX_BATCH} FOR UPDATE SKIP LOCKED)
    RETURNING id, "to", template, payload, attempts`;

  // The orders in this batch whose customer has been anonymised (one query for the batch).
  const numbers = [
    ...new Set(rows.flatMap((r) => (typeof (r.payload as OrderEmailPayload)?.number === "string" ? [(r.payload as OrderEmailPayload).number] : []))),
  ];
  const anonymised = new Set(
    numbers.length
      ? (await prisma.order.findMany({ where: { number: { in: numbers }, customer: { anonymisedAt: { not: null } } }, select: { number: true } })).map(
          (o) => o.number,
        )
      : [],
  );

  const run: OutboxRun = { sent: 0, failed: 0, retrying: 0, cancelled: 0 };
  if (rows.length === 0) return run;
  // The shop's phone and email for the customer emails: the Owner's Store details, read once for the batch.
  const shop = await getStoreDetails();
  const contact = { phone: shop.phone, email: shop.email };

  for (const row of rows) {
    let payload = row.payload as OrderEmailPayload;
    // The order number for file names and log lines; the security email is about an account, not an order.
    const order = typeof payload?.number === "string" ? payload.number : row.template === SIGN_IN_ALERT_TEMPLATE ? "account" : "unknown order";
    // The shop's copy goes on, stripped; a row Anonymise already cut to "anonymised" (or with no real address) is cancelled below.
    if (anonymised.has(order) && row.template === ORDER_NEW_OWNER_TEMPLATE && row.to !== ANONYMISED_VALUE && isValidRecipient(row.to)) {
      payload = withoutCustomerDetails(payload);
      await prisma.emailOutbox.updateMany({ where: { id: row.id, status: "PENDING" }, data: { payload } });
    } else if (anonymised.has(order)) {
      run.cancelled++;
      await prisma.emailOutbox.updateMany({
        where: { id: row.id, status: "PENDING" },
        data: { status: "CANCELLED", to: "anonymised", payload: { number: order }, lastError: ANONYMISED_NOTE },
      });
      continue;
    }
    const fail = async (error: string) => {
      run.failed++;
      console.error(`[worker] email ${row.template} for ${order} failed for good: ${error}`);
      await prisma.emailOutbox.updateMany({
        where: { id: row.id, status: "PENDING" },
        data: { status: "FAILED", attempts: { increment: 1 }, lastError: error },
      });
    };

    if (!isValidRecipient(row.to)) {
      await fail("Recipient isn't a valid email address");
      continue;
    }
    let message;
    try {
      if (!isEmailTemplate(row.template)) throw new Error("Unknown template");
      const mail = renderOutboxEmail(row.template, payload, contact);
      message = { id: row.id, to: row.to, template: row.template, order, ...mail };
    } catch (e) {
      await fail(`Can't render: ${describe(e)}`);
      continue;
    }

    try {
      await transport.send(message);
    } catch (e) {
      const error = describe(e);
      const attempts = row.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await fail(error);
        continue;
      }
      run.retrying++;
      const wait = BACKOFF_MINUTES[attempts - 1]!;
      await prisma.emailOutbox.updateMany({
        where: { id: row.id, status: "PENDING" },
        data: { attempts, lastError: error, sendAfter: new Date(now.getTime() + wait * 60_000) },
      });
      continue;
    }
    run.sent++;
    await prisma.emailOutbox.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "SENT", sentAt: now, lastError: null } });
  }
  return run;
}
