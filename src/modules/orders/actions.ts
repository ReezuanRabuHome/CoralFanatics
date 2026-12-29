"use server";
import { revalidatePath } from "next/cache";
import { parseDollars } from "@/lib/money";
import { requireActor } from "@/modules/auth/session";
import * as orders from "./service";

/**
 * Thin wrappers for the order screens (Task 2). The service re-checks every permission and rule.
 * (`cancelOrderAdminAction`, not `cancelOrderAction`: that name is the shopper's own cancel in checkout/actions.ts.)
 */
const refresh = (input: unknown) => {
  revalidatePath("/admin/orders");
  const n = input && typeof input === "object" && "number" in input ? String((input as { number: unknown }).number) : "";
  if (/^CF-\d{4,9}$/i.test(n)) revalidatePath(`/admin/orders/${n.toUpperCase()}`);
};

export async function advanceOrderAction(input: unknown) {
  const actor = await requireActor();
  const r = await orders.advanceOrder(actor, input);
  refresh(input);
  return r;
}

export async function cancelOrderAdminAction(input: unknown) {
  const actor = await requireActor();
  const r = await orders.cancelOrder(actor, input);
  refresh(input);
  return r;
}

export async function recordRefundAction(input: unknown) {
  const actor = await requireActor();
  // The screen sends the amount as typed in S$ ("85" or "85.50"); it becomes integer cents here, on the server.
  const typed = input && typeof input === "object" && "amount" in input ? (input as { amount: unknown }).amount : undefined;
  if (typed !== undefined && (typeof typed !== "string" || parseDollars(typed) === null))
    return { ok: false as const, error: "Enter the amount refunded in dollars, e.g. 85 or 85.50." };
  const r = await orders.recordRefund(actor, typed === undefined ? input : { ...(input as object), amountCents: parseDollars(typed as string) });
  refresh(input);
  return r;
}

export async function resolveReviewAction(input: unknown) {
  const actor = await requireActor();
  const r = await orders.resolveReview(actor, input);
  refresh(input);
  return r;
}

export async function addOrderNoteAction(input: unknown) {
  const actor = await requireActor();
  const r = await orders.addOrderNote(actor, input);
  refresh(input);
  return r;
}

export async function markMoveDoneAction(input: unknown) {
  const actor = await requireActor();
  const r = await orders.markMoveDone(actor, input);
  refresh(input);
  return r;
}

export async function markPreOrderArrivedAction(input: unknown) {
  const actor = await requireActor();
  const r = await orders.markPreOrderArrived(actor, input);
  refresh(input);
  return r;
}

export async function setOrderDayAction(input: unknown) {
  const actor = await requireActor();
  const r = await orders.setOrderDay(actor, input);
  refresh(input);
  return r;
}
