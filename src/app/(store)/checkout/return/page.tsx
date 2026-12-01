import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "@/env";
import { orderPanelView } from "@/modules/checkout/order-access";
import { ORDER_COOKIE } from "@/modules/checkout/service";
import { NotOnThisDevice } from "../NotOnThisDevice";
import { ReturnStatus } from "./ReturnStatus";

export const metadata: Metadata = { title: "Checking your payment" };

/**
 * Where HitPay sends the shopper back (`/checkout/return?order=CF-10043`). The address is never trusted: the order
 * is shown only to the browser holding its `cf_order` cookie, and only HitPay's verified webhook marks it paid.
 * HitPay's own `status` in the address is ignored. Paid orders go straight to the confirmation; otherwise the page
 * keeps asking the shop (ReturnStatus).
 */
export default async function ReturnPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { order } = await searchParams;
  const number = typeof order === "string" ? order : "";
  const r = number ? await orderPanelView((await cookies()).get(ORDER_COOKIE)?.value, number) : null;
  if (!r) return <NotOnThisDevice />;
  if (r.status === "paid") redirect(`/checkout/confirmation?order=${encodeURIComponent(r.view.number)}`);
  return <ReturnStatus view={r.view} initial={r.status} holdSeconds={env.HOLD_MINUTES * 60} />;
}
