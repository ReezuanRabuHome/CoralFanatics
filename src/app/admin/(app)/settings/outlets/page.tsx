import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { requirePermission } from "@/modules/auth/session";
import { listOutletsForAdmin } from "@/modules/outlets/service";
import { OutletList } from "./OutletList";

export const metadata: Metadata = { title: "Outlets" };

/** Settings → Outlets: the Owner adds, edits, closes and reopens the shop's outlets (outlets design, decision 1). */
export default async function OutletsPage() {
  const actor = await requirePermission("settings.manage");
  const r = await listOutletsForAdmin(actor);
  if (!r.ok) throw new Error(r.error);
  return (
    <div className="mx-auto max-w-[880px]">
      <Link href="/admin/settings" className="inline-flex min-h-11 items-center gap-1 text-[14px] text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden /> Settings
      </Link>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Outlets</h1>
      <p className="mt-1 text-fg-2">
        Where corals and stock sit, and where shoppers collect. A closed outlet stays in the history but takes no new stock or collections, and shoppers
        don&apos;t see it. Move its corals and stock to another outlet before closing it.
      </p>
      <OutletList
        outlets={r.outlets.map((o) => ({
          id: o.id,
          name: o.name,
          shortName: o.shortName,
          slug: o.slug,
          addressLines: [...o.addressLines],
          postalCode: o.postalCode,
          hours: o.hours,
          sortOrder: o.sortOrder,
          active: o.active,
          corals: o.holdings.corals.length,
          sizes: o.holdings.stock.length,
        }))}
      />
    </div>
  );
}
