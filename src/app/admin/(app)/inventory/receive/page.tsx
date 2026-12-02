import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { requirePermission } from "@/modules/auth/session";
import { listStock } from "@/modules/inventory/service";
import { activeOutlets } from "@/modules/outlets/read";
import { ReceiveForm } from "./ReceiveForm";

export const metadata: Metadata = { title: "Receive stock" };

export default async function ReceivePage() {
  const actor = await requirePermission("inventory.adjust");
  const [r, outlets] = await Promise.all([listStock(actor, {}), activeOutlets()]);
  if (!r.ok) throw new Error(r.error);
  // One entry per size (not per outlet), with what each outlet holds now.
  const sizes = new Map<string, { id: string; product: string; size: string; sku: string; onHandAt: Record<string, number> }>();
  for (const s of r.rows.filter((x) => !x.archived)) {
    const e = sizes.get(s.variantId) ?? { id: s.variantId, product: s.productName, size: s.variantName, sku: s.sku, onHandAt: {} };
    e.onHandAt[s.outletId] = s.onHand;
    sizes.set(s.variantId, e);
  }
  return (
    <div className="mx-auto max-w-[720px]">
      <Link href="/admin/inventory" className="inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Inventory
      </Link>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Receive stock</h1>
      <p className="mt-1 text-fg-2">
        Choose the outlet the delivery arrived at, then add the sizes and how many of each. They are all added together under one reference.
      </p>
      <ReceiveForm sizes={[...sizes.values()]} outlets={outlets.map((o) => ({ id: o.id, name: o.name }))} />
    </div>
  );
}
