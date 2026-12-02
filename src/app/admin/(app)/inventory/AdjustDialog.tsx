"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatPrice, parseDollars } from "@/lib/money";
import { adjustStockAction, countStockAction } from "@/modules/inventory/actions";
import { ADJUST_REASONS, type AdjustReason } from "@/modules/inventory/stock";
import { useHydrated } from "@/lib/use-hydrated";

export type AdjustTarget = {
  inventoryItemId: string;
  productName: string;
  variantName: string;
  /** The outlet whose stock this is (one row per size and outlet). */
  outletName?: string;
  onHand: number;
  reserved: number;
  priceCents: number;
  isLivestock: boolean;
  /** An archived size can have stock taken off and be counted, but not added to. */
  archived?: boolean;
  /** May record a sale at another price than the list price (catalog.price; the server checks again). */
  canSetPrice?: boolean;
};

const selectClass = "h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none";
const WHOLE = /^\d{1,7}$/;

/** One size's stock change: a reason, how many (or the counted number), and for a sale the price paid. The service checks it all again. */
export function AdjustDialog({ target }: { target: AdjustTarget }) {
  const router = useRouter();
  const ready = useHydrated();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<AdjustReason>("in_store_sale");
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; calm: boolean } | null>(null);

  const isCount = ADJUST_REASONS[reason].sign === 0;
  const isSale = reason === "in_store_sale";
  const reasons = (Object.keys(ADJUST_REASONS) as AdjustReason[]).filter(
    (k) => (!("livestockOnly" in ADJUST_REASONS[k]) || target.isLivestock) && !(target.archived && ADJUST_REASONS[k].sign > 0),
  );
  const qty = WHOLE.test(quantity) ? Number(quantity) : null;
  const available = target.onHand - target.reserved;

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setReason("in_store_sale");
      setQuantity("");
      setPrice("");
      setNote("");
      setReference("");
      setError(null);
      setDone(null);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (qty === null) return setError("Enter a whole number.");
    if (!isCount && qty < 1) return setError("Enter a quantity of 1 or more.");
    let pricePaidCents: number | undefined;
    if (isSale && target.canSetPrice && price.trim()) {
      const c = parseDollars(price);
      if (c === null) return setError("Enter the price in dollars, like 25 or 25.50.");
      pricePaidCents = c;
    }
    setBusy(true);
    try {
      const r = isCount
        ? await countStockAction({ inventoryItemId: target.inventoryItemId, counted: qty, note: note.trim() || undefined })
        : await adjustStockAction({
            inventoryItemId: target.inventoryItemId,
            reason,
            quantity: qty,
            note: note.trim() || undefined,
            reference: reference.trim() || undefined,
            pricePaidCents,
          });
      if (!r.ok) return setError(r.error);
      const calm = "changed" in r && !r.changed;
      const message = "message" in r && typeof r.message === "string" ? r.message : "No change: the count matches.";
      setDone(calm ? { text: message, calm: true } : { text: `On hand is now ${r.onHand}.`, calm: false });
      router.refresh();
    } catch {
      setError("Something went wrong. Reload the page and check the stock before trying again.");
    } finally {
      setBusy(false);
    }
  }

  const id = (n: string) => `${uid}-${n}`;
  const label = `${target.productName}, ${target.variantName}${target.outletName ? ` at ${target.outletName}` : ""}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-11" aria-label={`Adjust ${label}`} data-hydrates="" data-ready={ready ? "true" : undefined}>
          Adjust
        </Button>
      </DialogTrigger>
      <DialogContent title="Adjust stock" description={`${label}. On hand ${target.onHand}, ${target.reserved} in checkouts.`}>
        {done ? (
          <div className="space-y-4">
            <Alert tone={done.calm ? "info" : "success"}>{done.text}</Alert>
            <Button className="h-11 w-full" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        ) : (
          <form onSubmit={save} noValidate className="space-y-4">
            {error && <Alert>{error}</Alert>}
            <div>
              <Label htmlFor={id("reason")}>Reason</Label>
              <select id={id("reason")} value={reason} onChange={(e) => setReason(e.target.value as AdjustReason)} className={selectClass}>
                {reasons.map((k) => (
                  <option key={k} value={k}>
                    {ADJUST_REASONS[k].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor={id("qty")}>{isCount ? "Counted number" : "Quantity"}</Label>
              <Input id={id("qty")} value={quantity} inputMode="numeric" autoComplete="off" onChange={(e) => setQuantity(e.target.value)} />
              {isCount && <p className="mt-1.5 text-[13px] text-fg-2">Count what is on the shelf. The difference is recorded.</p>}
              {!isCount && ADJUST_REASONS[reason].sign < 0 && <p className="mt-1.5 text-[13px] text-fg-2">{available} available.</p>}
            </div>
            {isSale && !target.canSetPrice && (
              <p className="text-[14px] text-fg-2">
                Sold at the list price: {formatPrice(target.priceCents * (qty && qty > 0 ? qty : 1))}. Ask the Owner to record a different price.
              </p>
            )}
            {isSale && target.canSetPrice && (
              <div>
                <Label htmlFor={id("price")}>Price paid (S$)</Label>
                <Input id={id("price")} value={price} inputMode="decimal" autoComplete="off" onChange={(e) => setPrice(e.target.value)} />
                <p className="mt-1.5 text-[13px] text-fg-2">
                  Leave blank for the list price: {formatPrice(target.priceCents * (qty && qty > 0 ? qty : 1))}
                  {qty && qty > 1 ? ` (${formatPrice(target.priceCents)} each)` : ""}.
                </p>
              </div>
            )}
            {!isCount && (
              <div>
                <Label htmlFor={id("ref")}>Reference (optional)</Label>
                <Input id={id("ref")} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
              </div>
            )}
            <div>
              <Label htmlFor={id("note")}>Note (optional)</Label>
              <Input id={id("note")} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </div>
            <Button type="submit" className="h-11 w-full" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
