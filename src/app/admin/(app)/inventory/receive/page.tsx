import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { requirePermission } from "@/modules/auth/session";
import { listStock } from "@/modules/inventory/service";
import { ReceiveForm } from "./ReceiveForm";

export const metadata: Metadata = { title: "Receive stock" };

export default async function ReceivePage() {
  const actor = await requirePermission("inventory.adjust");
  const r = await listStock(actor, {});
  if (!r.ok) throw new Error(r.error);
  return (
    <div className="mx-auto max-w-[720px]">
      <Link href="/admin/inventory" className="inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Inventory
      </Link>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Receive stock</h1>
      <p className="mt-1 text-fg-2">Add the sizes that arrived and how many of each. They are all added together under one reference.</p>
      <ReceiveForm
        sizes={r.rows
          .filter((s) => !s.archived)
          .map((s) => ({ id: s.inventoryItemId, product: s.productName, size: s.variantName, sku: s.sku, onHand: s.onHand }))}
      />
    </div>
  );
}
