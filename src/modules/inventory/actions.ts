"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as stock from "./service";

/** Thin wrappers for the inventory screens. The service re-checks every rule. */
const refresh = () => {
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/products");
};

export async function adjustStockAction(input: unknown) {
  const actor = await requireActor();
  const r = await stock.adjustStock(actor, input);
  refresh();
  return r;
}

export async function countStockAction(input: unknown) {
  const actor = await requireActor();
  const r = await stock.countStock(actor, input);
  refresh();
  return r;
}

export async function receiveStockAction(input: unknown) {
  const actor = await requireActor();
  const r = await stock.receiveStock(actor, input);
  refresh();
  return r;
}

export async function setThresholdAction(input: unknown) {
  const actor = await requireActor();
  const r = await stock.setThreshold(actor, input);
  refresh();
  return r;
}

export async function transferStockAction(input: unknown) {
  const actor = await requireActor();
  const r = await stock.transferStock(actor, input);
  refresh();
  return r;
}
