import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { env } from "@/env";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { ENDING_SOON_DAYS } from "@/modules/memberships/rules";
import { needsAttention, overviewSnapshot, revenueCards, workerAttention, type NeedsAttention, type RevenueCards } from "@/modules/overview/service";
import { reportQueryToParams } from "@/modules/reports/range";
import type { SalesFigures } from "@/modules/reports/sales";
import { placedAt } from "./orders/format";
import { PaymentPill } from "./pills";

export const metadata: Metadata = { title: "Overview" };

const SG = "Asia/Singapore";
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-SG")} ${n === 1 ? one : many}`;

function greeting(now: Date): string {
  const hour = Number(new Intl.DateTimeFormat("en-SG", { hour: "numeric", hourCycle: "h23", timeZone: SG }).format(now));
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** "2 days", "5 hours", "under an hour" since the date. */
function age(from: Date, now: Date): string {
  const hours = Math.floor((now.getTime() - from.getTime()) / 3_600_000);
  if (hours < 1) return "under an hour";
  if (hours < 48) return plural(hours, "hour");
  return plural(Math.floor(hours / 24), "day");
}

type Line = { key: string; count: number; title: string; detail?: string; href: string };

/**
 * The Needs attention lines. A count of zero says so plainly, in quieter text, and still links to its list. The worker's
 * warning comes first, and only when there is one (the Owner and the Developer only).
 */
function attentionLines(a: NeedsAttention, worker: { warning: string | null; href: string } | null): Line[] {
  const lines: Line[] = [];
  if (worker?.warning) lines.push({ key: "worker", count: 1, title: worker.warning, detail: "See System for its last run.", href: worker.href });
  if (a.collectionsToday + a.deliveriesToday === 0) {
    lines.push({ key: "prepare", count: 0, title: "Nothing to prepare today.", href: "/admin/orders" });
  } else {
    lines.push({
      key: "collections",
      count: a.collectionsToday,
      title: a.collectionsToday ? `${plural(a.collectionsToday, "collection")} to prepare today` : "No collections to prepare today",
      href: a.links.collectionsToday,
    });
    lines.push({
      key: "deliveries",
      count: a.deliveriesToday,
      title: a.deliveriesToday ? `${plural(a.deliveriesToday, "delivery", "deliveries")} to prepare today` : "No deliveries to prepare today",
      href: a.links.deliveriesToday,
    });
  }
  lines.push({
    key: "review",
    count: a.needsReview,
    title: a.needsReview ? `${plural(a.needsReview, "order")} ${a.needsReview === 1 ? "needs" : "need"} review` : "No orders need review",
    detail: a.needsReview ? "A payment needs a look: paid twice, too late or the wrong amount." : undefined,
    href: a.links.needsReview,
  });
  lines.push({
    key: "awaiting",
    count: a.awaitingPayment,
    title: a.awaitingPayment ? `${plural(a.awaitingPayment, "order")} awaiting payment for over 10 minutes` : "No payments waiting over 10 minutes",
    detail: a.awaitingPayment ? `Their items are held until the ${env.HOLD_MINUTES}-minute hold ends, then go back on sale.` : undefined,
    href: a.links.awaitingPayment,
  });
  if (a.lowStock) {
    // Rows are a size at an outlet; the title counts sizes, each once (review M8).
    const flagged = a.lowStock.low + a.lowStock.out;
    lines.push({
      key: "stock",
      count: a.lowStock.sizes,
      title: flagged ? `${plural(a.lowStock.sizes, "size")} low or out at an outlet` : "Every published size is above its low-stock number",
      detail: flagged
        ? a.lowStock.items.map((i) => `${i.name}, ${i.size} at ${i.outlet} (${i.available} available)`).join(" · ") +
          (flagged > a.lowStock.items.length ? ` · and ${flagged - a.lowStock.items.length} more` : "")
        : undefined,
      href: a.links.lowStock,
    });
  }
  const { corals, products } = a.missingPhotos;
  if (corals)
    lines.push({ key: "coral-photos", count: corals, title: `${plural(corals, "coral")} on sale without a photo`, href: a.links.coralsWithoutPhotos });
  if (products)
    lines.push({
      key: "product-photos",
      count: products,
      title: `${plural(products, "published product")} without a photo`,
      href: a.links.productsWithoutPhotos,
    });
  if (!corals && !products) lines.push({ key: "photos", count: 0, title: "Every published coral and product has a photo", href: a.links.coralsWithoutPhotos });
  // Only when some end soon: the shop renews them in person, so a quiet "none" line would be noise.
  if (a.membersEndingSoon)
    lines.push({
      key: "members",
      count: a.membersEndingSoon,
      title: `${plural(a.membersEndingSoon, "membership")} ${a.membersEndingSoon === 1 ? "ends" : "end"} in the next ${ENDING_SOON_DAYS} days`,
      href: a.links.membersEndingSoon,
    });
  return lines;
}

function Tile({ label, value, detail, href, revenue }: { label: string; value: string; detail: string; href?: string; revenue?: boolean }) {
  const body = (
    <>
      <p className="text-[13px] text-fg-2">{label}</p>
      <p className="tabular mt-1 font-heading text-[26px] font-medium">{value}</p>
      <p className="mt-1 text-xs text-fg-2">{detail}</p>
    </>
  );
  return (
    <Card className="p-4" data-revenue={revenue ? "" : undefined}>
      {href ? (
        <Link href={href} className="-m-4 block rounded-[10px] p-4 hover:bg-surface-3/50">
          {body}
        </Link>
      ) : (
        body
      )}
    </Card>
  );
}

const figuresDetail = (f: SalesFigures) => `${plural(f.orders, "paid order")}${f.refundsCents ? ` · less ${formatPrice(f.refundsCents)} refunded` : ""}`;

function SalesChart({ days }: { days: RevenueCards["days"] }) {
  const max = Math.max(1, ...days.map((d) => d.netCents));
  const total = days.reduce((n, d) => n + d.netCents, 0);
  return (
    <>
      <div className="mt-6 flex h-40 items-end gap-1.5" role="img" aria-label={`Bar chart of daily sales over the last 14 days, ${formatPrice(total)} in all`}>
        {days.map((d, i) => (
          <div key={d.key} className="flex h-full flex-1 flex-col justify-end" title={`${d.label}: ${formatPrice(d.netCents)}`}>
            <div
              className={cn("w-full rounded-t-[3px]", i === days.length - 1 ? "bg-glow" : "bg-glow-2/45")}
              style={{ height: `${d.netCents > 0 ? Math.max(2, (d.netCents / max) * 100) : 0}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between border-t border-line pt-2 text-[11px] text-fg-2">
        <span>{days[0]?.label.replace(/ \d{4}$/, "")}</span>
        <span>Today</span>
      </div>
    </>
  );
}

export default async function AdminOverview() {
  const actor = await requirePermission("dashboard.view");
  const now = new Date();
  // Revenue is left out of the HTML entirely for roles without it (not just hidden): it is never even computed.
  const [showRevenue, reportsLink, showSystem] = await Promise.all([
    isActorAllowed(actor, "dashboard.revenue"),
    isActorAllowed(actor, "reports.view"),
    isActorAllowed(actor, "system.view"),
  ]);
  const [attention, snapshot, revenue, worker] = await Promise.all([
    needsAttention(actor, now),
    overviewSnapshot(actor, { now, withTotals: showRevenue }),
    showRevenue ? revenueCards(actor, now) : null,
    showSystem ? workerAttention(actor, now) : null,
  ]);
  if (!attention.ok) throw new Error(attention.error);
  if (!snapshot.ok) throw new Error(snapshot.error);
  if (revenue && !revenue.ok) throw new Error(revenue.error);
  const cards = revenue?.ok ? revenue : null;
  const salesHref = (range: { from: string; to: string }) =>
    reportsLink ? `/admin/reports?${reportQueryToParams({ report: "sales", group: "day", ...range })}` : undefined;
  const lines = attentionLines(attention, worker?.ok ? worker : null);
  const today = new Intl.DateTimeFormat("en-SG", { weekday: "long", day: "numeric", month: "long", timeZone: SG }).format(now);
  const s = snapshot;

  return (
    <div className="mx-auto max-w-[1280px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">
        {greeting(now)}, {actor.name.split(" ")[0]}
      </h1>
      <p className="mt-1 text-fg-2">{today}</p>

      <Card className="mt-6" data-needs-attention="">
        <CardHeader>
          <CardTitle>Needs attention</CardTitle>
        </CardHeader>
        <ul className="divide-y divide-line">
          {lines.map((l) => (
            <li key={l.key} data-attention={l.key} data-count={l.count}>
              <Link href={l.href} className="flex min-h-11 items-center gap-4 px-5 py-3 hover:bg-surface-3/50">
                <div className="min-w-0 flex-1">
                  <p className={cn("font-semibold", l.count === 0 && "font-normal text-fg-2")}>{l.title}</p>
                  {l.detail && <p className="text-[13px] text-fg-2">{l.detail}</p>}
                </div>
                <ChevronRight className="size-4 shrink-0 text-fg-3" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      <section aria-label="Today in numbers" className={cn("mt-6 grid grid-cols-2 gap-4", cards ? "md:grid-cols-3 xl:grid-cols-6" : "md:grid-cols-3")}>
        {cards && (
          <>
            <Tile
              label="Sales today"
              value={formatPrice(cards.today.netCents)}
              detail={figuresDetail(cards.today)}
              href={salesHref(cards.ranges.today)}
              revenue
            />
            <Tile
              label="Sales, last 7 days"
              value={formatPrice(cards.week.netCents)}
              detail={figuresDetail(cards.week)}
              href={salesHref(cards.ranges.week)}
              revenue
            />
            <Tile
              label="Sales, last 30 days"
              value={formatPrice(cards.month.netCents)}
              detail={figuresDetail(cards.month)}
              href={salesHref(cards.ranges.month)}
              revenue
            />
          </>
        )}
        <Tile
          label="Orders today"
          value={s.ordersToday.total.toLocaleString("en-SG")}
          detail={`${s.ordersToday.byMethod.COLLECTION} collection · ${s.ordersToday.byMethod.DELIVERY} delivery`}
          href="/admin/orders?tab=all"
        />
        <Tile
          label="Awaiting payment"
          value={s.awaitingPayment.toLocaleString("en-SG")}
          detail="In HitPay checkout"
          href="/admin/orders?tab=awaiting-payment"
        />
        <Tile
          label="To fulfil"
          value={s.toFulfil.count.toLocaleString("en-SG")}
          detail={s.toFulfil.oldestPlacedAt ? `Oldest placed ${age(s.toFulfil.oldestPlacedAt, now)} ago` : "Nothing waiting"}
          href="/admin/orders"
        />
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        {cards && (
          <Card className="p-5 lg:col-span-3" data-revenue="">
            <CardTitle>Sales, last 14 days</CardTitle>
            <p className="text-xs text-fg-2">Paid orders by the Singapore day they were paid, less refunds</p>
            <SalesChart days={cards.days} />
          </Card>
        )}
        <Card className={cards ? "lg:col-span-2" : "lg:col-span-5"}>
          <CardHeader>
            <CardTitle>Recent orders</CardTitle>
          </CardHeader>
          {s.recent.length === 0 ? (
            <p className="px-5 py-4 text-fg-2">No orders yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {s.recent.map((o) => (
                <li key={o.number}>
                  <Link href={`/admin/orders/${o.number}`} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 hover:bg-surface-3/50">
                    <span className="tabular w-24 font-semibold">{o.number}</span>
                    <span className="flex-1">
                      <PaymentPill v={o.paymentStatus} />
                    </span>
                    <span className="hidden text-[13px] text-fg-2 sm:inline">{placedAt(o.placedAt)}</span>
                    {o.totalCents !== null && (
                      <span className="tabular" data-revenue="">
                        {formatPrice(o.totalCents)}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4">
        <span className="font-semibold">Livestock</span>
        <span className="tabular text-fg-2">
          <span className="font-semibold text-fg">{s.livestock.available}</span> available
        </span>
        <span className="tabular text-fg-2">
          <span className="font-semibold text-attention">{s.livestock.reserved}</span> reserved
        </span>
        <span className="tabular text-fg-2">
          <span className="font-semibold text-fg">{s.livestock.sold7d}</span> sold in the last 7 days
        </span>
        <Link href="/admin/livestock" className="link ml-auto inline-flex min-h-11 items-center font-semibold">
          Open livestock board →
        </Link>
      </Card>
    </div>
  );
}
