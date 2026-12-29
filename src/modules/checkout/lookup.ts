import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { memberDiscountOf, sortItems, whenLabel } from "./order-access";

/**
 * Order lookup by order number and email, for shoppers without the order cookie (another device, or later).
 * The answer is the same words whichever of the two was wrong, and both cases do the same work (one lookup by
 * number, then a constant-time comparison of the email's hash), so neither the reply nor its timing says which
 * field was wrong. The action in front of it limits each visitor to 10 lookups in 15 minutes.
 */
export const NOT_FOUND = "We couldn't find that order.";

export type OrderSummary = {
  number: string;
  /** Plain status words, e.g. "Waiting for payment", "Paid, being prepared", "Ready to collect". */
  status: string;
  steps: { label: string; done: boolean }[];
  /** The day the order was placed, in Singapore. */
  placedOn: string;
  method: "COLLECTION" | "DELIVERY";
  /** The chosen day and window. */
  when: string;
  items: { title: string; detail: string; qty: number; lineCents: number }[];
  /** The member discount the order took: the rate and amount, never the code. Null without one. */
  memberDiscount: { ratePercent: number; cents: number } | null;
  totalCents: number;
};

const schema = z.object({
  number: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^CF-\d{5,9}$/),
  email: z.string().trim().toLowerCase().min(3).max(254),
});

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest();

type Row = {
  status: string;
  paymentStatus: string;
  fulfilmentStatus: string;
  fulfilmentMethod: "COLLECTION" | "DELIVERY";
};

function statusWords(o: Row): string {
  const paid = o.paymentStatus === "PAID" || o.status === "CONFIRMED" || o.status === "COMPLETED";
  if (o.paymentStatus === "REFUNDED") return "Refunded";
  if (o.paymentStatus === "PARTIALLY_REFUNDED") return "Partly refunded";
  if (o.status === "CANCELLED" && !paid) return "Cancelled";
  if (o.status === "EXPIRED" && !paid) return "Hold ended without payment";
  if (o.status === "PENDING_PAYMENT") return "Waiting for payment";
  // Paid after its hold ended: the shop checks it and gets in touch.
  if (o.status === "EXPIRED" || o.status === "CANCELLED") return "Payment received, we'll be in touch";
  switch (o.fulfilmentStatus) {
    case "READY_FOR_COLLECTION":
      return "Ready to collect";
    case "OUT_FOR_DELIVERY":
      return "Out for delivery";
    case "COLLECTED":
      return "Collected";
    case "DELIVERED":
      return "Delivered";
    case "CANCELLED":
      return "Cancelled";
    default:
      return "Paid, being prepared";
  }
}

function steps(o: Row): { label: string; done: boolean }[] {
  const paid = o.paymentStatus === "PAID" || o.status === "CONFIRMED" || o.status === "COMPLETED";
  const collection = o.fulfilmentMethod === "COLLECTION";
  const f = o.fulfilmentStatus;
  return [
    { label: "Order placed", done: true },
    { label: "Payment confirmed", done: paid },
    { label: collection ? "Ready to collect" : "Out for delivery", done: ["READY_FOR_COLLECTION", "OUT_FOR_DELIVERY", "COLLECTED", "DELIVERED"].includes(f) },
    { label: collection ? "Collected" : "Delivered", done: f === "COLLECTED" || f === "DELIVERED" },
  ];
}

export async function lookupOrder(input: unknown): Promise<{ ok: true; order: OrderSummary } | { ok: false; error: string; code: "NOT_FOUND" }> {
  const parsed = schema.safeParse(input);
  // Bad input does the same work as a real miss: one lookup and one comparison.
  const number = parsed.success ? parsed.data.number : "CF-00000";
  const email = parsed.success ? parsed.data.email : "";
  const o = await prisma.order.findUnique({ where: { number }, select: { id: true, contactEmail: true } });
  const matched = timingSafeEqual(sha256(email), sha256(o?.contactEmail.toLowerCase() ?? "\u0000no order")) && parsed.success && !!o;
  if (!matched || !o) return { ok: false, error: NOT_FOUND, code: "NOT_FOUND" };

  const full = await prisma.order.findUniqueOrThrow({
    where: { id: o.id },
    select: {
      number: true,
      status: true,
      paymentStatus: true,
      fulfilmentStatus: true,
      fulfilmentMethod: true,
      scheduledDate: true,
      scheduledWindow: true,
      hasPreOrder: true,
      totalCents: true,
      discountCents: true,
      memberRatePercent: true,
      createdAt: true,
      items: { select: { productName: true, variantName: true, specimenCode: true, quantity: true, lineTotalCents: true } },
    },
  });
  return {
    ok: true,
    order: {
      number: full.number,
      status: statusWords(full),
      steps: steps(full),
      placedOn: full.createdAt.toLocaleDateString("en-SG", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Singapore" }),
      method: full.fulfilmentMethod,
      when: whenLabel(full.scheduledDate, full.scheduledWindow, full.hasPreOrder),
      items: sortItems(full.items).map((i) => ({
        title: i.productName,
        detail: i.specimenCode ?? i.variantName ?? "",
        qty: i.quantity,
        lineCents: i.lineTotalCents,
      })),
      memberDiscount: memberDiscountOf(full),
      totalCents: full.totalCents,
    },
  };
}
