"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as customers from "./service";

/** Thin wrappers for the customer screens. The service re-checks every permission and rule, and writes the audit row. */
const refresh = (input: unknown) => {
  revalidatePath("/admin/customers");
  const id = input && typeof input === "object" && "id" in input ? String((input as { id: unknown }).id) : "";
  if (/^[a-z0-9]{1,100}$/i.test(id)) revalidatePath(`/admin/customers/${id}`);
};

export async function anonymiseCustomerAction(input: unknown) {
  const actor = await requireActor();
  const r = await customers.anonymiseCustomer(actor, input);
  refresh(input);
  return r.ok ? { ok: true as const } : r;
}

export async function updateCustomerNotesAction(input: unknown) {
  const actor = await requireActor();
  const r = await customers.updateCustomerNotes(actor, input);
  refresh(input);
  return r;
}
