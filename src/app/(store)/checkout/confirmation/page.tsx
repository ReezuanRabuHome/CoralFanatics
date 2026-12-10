import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Check, ChevronRight } from "lucide-react";
import { StorePhoto } from "@/components/store/StorePhoto";
import { StatusFlip } from "@/components/motion/StatusFlip";
import { formatPrice } from "@/lib/money";
import { confirmationView } from "@/modules/checkout/order-access";
import { ORDER_COOKIE } from "@/modules/checkout/service";
import { getStoreDetails } from "@/modules/store-details/read";
import { fulfilmentTexts } from "@/modules/store-details/rules";
import { NotOnThisDevice } from "../NotOnThisDevice";
import { ClearPaidLines } from "./ClearPaidLines";

/** The tab title follows what the page shows: "Order confirmed" only for a confirmed order. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const { order: asked } = await searchParams;
  const order = await confirmationView((await cookies()).get(ORDER_COOKIE)?.value, typeof asked === "string" ? asked : undefined);
  return { title: order?.state === "paid" ? "Order confirmed" : order?.state === "received" ? "Payment received" : "Your order" };
}

/**
 * The order confirmation: the real order, read on the server, shown only to the browser holding its `cf_order`
 * cookie, and only once HitPay's verified webhook has marked it paid. An order still waiting goes back to the
 * return page. Once paid, the bag drops the lines this order bought (ClearPaidLines).
 */
export default async function ConfirmationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { order: asked } = await searchParams;
  const order = await confirmationView((await cookies()).get(ORDER_COOKIE)?.value, typeof asked === "string" ? asked : undefined);
  if (!order) return <NotOnThisDevice />;
  if (order.state === "waiting" || order.state === "confirming" || order.state === "failed")
    redirect(`/checkout/return?order=${encodeURIComponent(order.number)}`);
  // The shop's phone and email as the Owner saved them in Store details (or the code defaults).
  const shop = await getStoreDetails();

  if (order.state === "expired")
    return (
      <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
        <div className="container-content pt-28 pb-24 lg:pt-36">
          <h1 className="t-section">This checkout has ended</h1>
          <p className="t-sub mt-4 max-w-[44ch] text-fg-2">
            The hold on order <span className="whitespace-nowrap">{order.number}</span> has ended and its items are back on sale. If you completed the payment,
            we&rsquo;ll email you about it. If not, your bag still has the items if you&rsquo;d like to check out again.
          </p>
          <Link href="/checkout" className="btn btn-primary mt-8">
            Back to checkout
          </Link>
        </div>
      </div>
    );

  if (order.state === "received")
    return (
      <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
        <div className="container-content pt-28 pb-24 lg:pt-36">
          <h1 className="t-section">We&rsquo;ve received your payment</h1>
          <p className="t-sub mt-4 max-w-[44ch] text-fg-2">
            Your payment for order <span className="whitespace-nowrap">{order.number}</span> came in after its hold had ended, and by then some of its items had
            sold. We&rsquo;ll refund your payment and send the details to {order.email}.
          </p>
          <p className="t-small mt-4 text-fg-2">
            Questions? Call {shop.phone} or email {shop.email}.
          </p>
        </div>
      </div>
    );

  const collection = order.method === "COLLECTION";
  return (
    <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
      <ClearPaidLines number={order.number} keys={order.bagKeys} />
      <div className="container-content pt-28 pb-24 lg:pt-36">
        <div className="flex flex-col items-center text-center">
          <span className="grid size-14 place-items-center rounded-full bg-[rgb(47_125_91/0.28)] text-[#8fe0b4]">
            <Check className="size-7" strokeWidth={2.25} />
          </span>
          <h1 className="t-section mt-6">Thank you{order.firstName ? `, ${order.firstName}` : ""}</h1>
          <p className="t-sub mt-4 max-w-[36ch] text-fg-2">
            Your order{" "}
            <span data-order-number className="font-semibold whitespace-nowrap text-fg">
              {order.number}
            </span>{" "}
            is confirmed. We&rsquo;ve sent the details to {order.email}.
          </p>
        </div>

        <div className="mx-auto mt-14 max-w-[640px] rounded-[10px] border border-line bg-surface-2 p-6 md:p-8">
          <div className="grid gap-6 border-b border-line pb-6 sm:grid-cols-2">
            <div>
              <p className="text-[13px] text-fg-2">{collection ? "Collection" : "Delivery"}</p>
              <p className="mt-1 font-semibold">{order.when}</p>
              {collection && order.collectFrom ? (
                <p className="t-small mt-1 text-fg-2" data-collect-from="">
                  At {order.collectFrom.name}, {order.collectFrom.address}. {order.collectFrom.hours}.
                </p>
              ) : (
                <p className="t-small mt-1 text-fg-2">{collection ? fulfilmentTexts(shop).collection.detail : order.address}</p>
              )}
            </div>
            <div>
              <p className="text-[13px] text-fg-2">What happens next</p>
              <p className="t-small mt-1">
                {collection ? "We'll email you when your order is ready to collect." : "We'll email you when your order is out for delivery."}
              </p>
            </div>
          </div>
          <ul className="mt-2">
            {order.items.map((it) => (
              <li key={it.code ?? `${it.title}-${it.detail}`} className="flex items-center gap-4 border-b border-line py-4 last:border-0">
                <div className="w-14 shrink-0 overflow-hidden rounded-xl">
                  <StorePhoto photo={it.photo} alt={it.title} tone={it.code ? "specimen" : "white"} compact sizes="56px" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold">{it.title}</p>
                  <p className="t-small text-fg-2">
                    {it.detail}
                    {it.qty > 1 ? ` × ${it.qty}` : ""}
                  </p>
                </div>
                {it.code && <StatusFlip status="SOLD" from="RESERVED" />}
                <span className="tabular text-[15px]">{formatPrice(it.lineCents)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-2 space-y-2 border-t border-line pt-4 text-[15px]">
            <div className="flex justify-between">
              <dt className="text-fg-2">Subtotal</dt>
              <dd className="tabular">{formatPrice(order.subtotalCents)}</dd>
            </div>
            {order.memberDiscount && (
              <div className="flex justify-between">
                <dt className="text-fg-2">Member discount ({order.memberDiscount.ratePercent}%)</dt>
                <dd className="tabular">−{formatPrice(order.memberDiscount.cents)}</dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt className="text-fg-2">{collection ? "Collection" : "Delivery"}</dt>
              <dd className="tabular">{order.deliveryFeeCents ? formatPrice(order.deliveryFeeCents) : "Free"}</dd>
            </div>
            <div className="flex justify-between pt-2 text-[19px] font-semibold">
              <dt>Total paid</dt>
              <dd className="tabular">{formatPrice(order.totalCents)}</dd>
            </div>
          </dl>
          <p className="t-small mt-6 border-t border-line pt-4 text-fg-2">
            Questions? Call {shop.phone} or email {shop.email}.
          </p>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-x-6 gap-y-4">
          <Link href="/new-arrivals" className="btn btn-primary">
            Continue shopping
          </Link>
          <Link href="/order-lookup" className="link text-[17px]">
            Track this order <ChevronRight className="size-4" strokeWidth={2} />
          </Link>
        </div>
      </div>
    </div>
  );
}
