"use server";
import { revalidatePath } from "next/cache";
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
  const r = await orders.recordRefund(actor, input);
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
