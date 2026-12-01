import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { can, type Permission } from "@/modules/auth/permissions";
import type { Actor } from "@/modules/auth/session";
import { getStaffToggles } from "@/modules/auth/session";

/** What the orders service (commands) and the read side (list, detail) share. */

type Tx = Prisma.TransactionClient;

export const NOT_FOUND = "That order doesn't exist.";
export const NO_VIEW = "You don't have permission to see orders.";

export const orderNumber = z
  .string({ error: "That isn't an order number." })
  .trim()
  .toUpperCase()
  .regex(/^CF-\d{4,9}$/, "That isn't an order number.");

/** The actor's permissions, with the Staff toggles read once. */
export async function allows(actor: Actor): Promise<(p: Permission) => boolean> {
  const toggles = await getStaffToggles();
  return (p) => can(actor, p, toggles);
}

// ── Money ──

/** A money payment. `amountCents` is what HitPay took: `takenCents` when the webhook recorded it, else the amount asked for. */
export type PaymentRow = { id: string; amountCents: number; refundedCents: number; status: string };

/** What a Payment row took: what HitPay reported (`takenCents`) when known, else what it asked for. */
export const takenOf = (p: { amountCents: number; takenCents: number | null }) => p.takenCents ?? p.amountCents;

/** Payments that took money (COMPLETED, or REFUNDED once given back in full), oldest first, at what each took. */
export async function moneyPayments(tx: Tx | typeof prisma, orderId: string): Promise<PaymentRow[]> {
  const rows = await tx.payment.findMany({
    where: { orderId, status: { in: ["COMPLETED", "REFUNDED"] } },
    orderBy: [{ paidAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, amountCents: true, takenCents: true, refundedCents: true, status: true },
  });
  return rows.map(({ takenCents, ...p }) => ({ ...p, amountCents: takenOf({ amountCents: p.amountCents, takenCents }) }));
}

export const paidOf = (ps: PaymentRow[]) => ps.reduce((n, p) => n + p.amountCents, 0);
export const refundedOf = (ps: PaymentRow[]) => ps.reduce((n, p) => n + p.refundedCents, 0);
export const refundableOf = (ps: PaymentRow[]) => Math.max(0, paidOf(ps) - refundedOf(ps));
