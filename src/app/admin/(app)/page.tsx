import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { sampleOrders, specimens } from "@/data/sample";
import { formatPrice } from "@/lib/money";
import { PrototypeMarker } from "@/components/admin/PrototypeMarker";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { lowStockSummary } from "@/modules/inventory/service";
import { PaymentPill } from "./pills";

export const metadata: Metadata = { title: "Overview" };

export default async function AdminOverview() {
  const actor = await requirePermission("dashboard.view");
  // Revenue is left out of the HTML entirely for roles without it (not just hidden).
  const showRevenue = await isActorAllowed(actor, "dashboard.revenue");
  // The one real item on this sample page: counts from the database (Phase 6 replaces the rest).
  const stock = (await isActorAllowed(actor, "inventory.adjust")) ? await lowStockSummary(actor) : null;
  const flagged = stock?.ok ? stock.low + stock.out : 0;
  const avail = specimens.filter((s) => s.status === "AVAILABLE").length;
  const reserved = specimens.filter((s) => s.status === "RESERVED").length;
  const sold = specimens.filter((s) => s.status === "SOLD").length;
  // Sample daily sales for the bar chart (layout only)
  const daily = [8, 12, 6, 14, 9, 18, 11, 7, 15, 13, 10, 16, 21, 12];

  const tiles: [string, string, string, boolean][] = [
    ["Today's sales", formatPrice(124000), "+18% vs 30-day avg", true],
    ["Orders today", "9", "3 collection · 6 delivery", false],
    ["Awaiting payment", "1", "In HitPay checkout", false],
    ["To fulfil", "3", "Oldest: 1 day", false],
  ];

  return (
    <div className="mx-auto max-w-[1280px]">
      <PrototypeMarker phase={6} />
      <h1 className="font-heading text-[30px] leading-tight font-medium">Good afternoon, {actor.name.split(" ")[0]}</h1>
      <p className="mt-1 text-fg-2">Thursday 26 November · sample data</p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Needs attention</CardTitle>
        </CardHeader>
        <ul className="divide-y divide-line">
          {[
            ["3 orders to fulfil", "1 collection today · 2 deliveries Sat", "/admin/orders"],
            [`${reserved} ${reserved === 1 ? "specimen" : "specimens"} reserved in checkout`, "Auto-release after 15 minutes if unpaid", "/admin/livestock"],
            ...(stock?.ok
              ? [
                  [
                    `${flagged} low-stock ${flagged === 1 ? "size" : "sizes"}`,
                    flagged === 0
                      ? "Every size is above its low-stock number"
                      : stock.items.map((i) => `${i.name}, ${i.size} (${i.available} available)`).join(" · ") +
                        (flagged > stock.items.length ? ` · and ${flagged - stock.items.length} more` : ""),
                    "/admin/inventory?state=low,out&published=1",
                  ],
                ]
              : []),
            ["All specimens have photos", "Placeholder report: 0 published items missing photos (prototype uses placeholders throughout)", "/admin/livestock"],
          ].map(([t, d, href]) => (
            <li key={t}>
              <Link href={href!} className="flex items-center gap-4 px-5 py-3 hover:bg-surface-3/50">
                <div className="flex-1">
                  <p className="font-semibold">{t}</p>
                  <p className="text-[13px] text-fg-2">{d}</p>
                </div>
                <ChevronRight className="size-4 text-fg-3" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      <section className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {tiles
          .filter(([, , , revenue]) => showRevenue || !revenue)
          .map(([k, v, d, revenue]) => (
            <Card key={k} className="p-4" data-revenue={revenue ? "" : undefined}>
              <p className="text-[13px] text-fg-2">{k}</p>
              <p className="tabular mt-1 font-heading text-[26px] font-medium">{v}</p>
              <p className="mt-1 text-xs text-fg-2">{d}</p>
            </Card>
          ))}
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        {showRevenue && (
          <Card className="p-5 lg:col-span-3" data-revenue="">
            <CardTitle>Sales, last 14 days</CardTitle>
            <p className="text-xs text-fg-2">Sample values (S$ hundreds)</p>
            <div className="mt-6 flex h-40 items-end gap-1.5" role="img" aria-label="Bar chart of sample daily sales">
              {daily.map((v, i) => (
                <div key={i} className="flex h-full flex-1 flex-col justify-end">
                  <div className={`w-full rounded-t-[3px] ${i === daily.length - 1 ? "bg-glow" : "bg-glow-2/45"}`} style={{ height: `${(v / 21) * 100}%` }} />
                </div>
              ))}
            </div>
            <div className="mt-2 flex justify-between text-[11px] text-fg-2">
              <span>13 Nov</span>
              <span>Today</span>
            </div>
          </Card>
        )}
        <Card className={showRevenue ? "lg:col-span-2" : "lg:col-span-5"}>
          <CardHeader>
            <CardTitle>Recent orders</CardTitle>
          </CardHeader>
          <ul className="divide-y divide-line">
            {sampleOrders.slice(0, 4).map((o) => (
              <li key={o.number}>
                <Link href={`/admin/orders/${o.number}`} className="flex items-center gap-3 px-5 py-2.5 hover:bg-surface-3/50">
                  <span className="tabular w-20 font-semibold">{o.number}</span>
                  <span className="flex-1">
                    <PaymentPill v={o.payment} />
                  </span>
                  {showRevenue && (
                    <span className="tabular" data-revenue="">
                      {formatPrice(o.totalCents)}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4">
        <span className="font-semibold">Livestock</span>
        <span className="tabular text-fg-2">
          <span className="font-semibold text-[#8fe0b4]">{avail}</span> available
        </span>
        <span className="tabular text-fg-2">
          <span className="font-semibold text-[#f5c46a]">{reserved}</span> reserved
        </span>
        <span className="tabular text-fg-2">
          <span className="font-semibold text-[#f5a090]">{sold}</span> sold (7d)
        </span>
        <Link href="/admin/livestock" className="link ml-auto font-semibold">
          Open livestock board →
        </Link>
      </Card>
    </div>
  );
}
