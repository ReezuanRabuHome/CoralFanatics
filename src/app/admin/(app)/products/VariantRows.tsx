"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { suggestSku } from "@/modules/catalog/sku";
import { dollars, type EditorVariant } from "./types";

/** One size as the form holds it: text exactly as typed, turned into numbers when saving. */
export type Row = {
  key: string;
  id?: string;
  name: string;
  sku: string;
  price: string;
  compare: string;
  threshold: string;
  opening: string;
  archived: boolean;
  onHand: number;
  reserved: number;
  hasHistory: boolean;
  skuLocked: boolean;
  /** A saved size: why it can't be deleted for good, or null. */
  deleteBlock: string | null;
};

let seq = 0;
export const blankRow = (): Row => ({
  key: `new${++seq}`,
  name: "",
  sku: "",
  price: "",
  compare: "",
  threshold: "0",
  opening: "",
  archived: false,
  onHand: 0,
  reserved: 0,
  hasHistory: false,
  skuLocked: false,
  deleteBlock: null,
});
export const rowsFrom = (variants: EditorVariant[]): Row[] =>
  variants.map((v) => ({
    key: v.id,
    id: v.id,
    name: v.name,
    sku: v.sku,
    price: dollars(v.priceCents),
    compare: v.compareAtPriceCents === null ? "" : dollars(v.compareAtPriceCents),
    threshold: String(v.lowStockThreshold),
    opening: "",
    archived: v.archived,
    onHand: v.onHand,
    reserved: v.reserved,
    hasHistory: v.hasHistory,
    skuLocked: v.skuLocked,
    deleteBlock: v.deleteBlock,
  }));

export const PRICE_NOTE = "Ask the Owner to change prices.";

/**
 * The sizes of a product, one block per size (stacked, so they read the same on a phone and an iPad).
 * A size with stock, orders or carts is archived; one that was never used is removed. With catalog.delete, a saved size
 * that was never ordered and isn't held can also be deleted for good, with its stock and history (the service checks again).
 */
export function VariantRows({
  rows,
  onChange,
  productName,
  priceLocked,
  canAdd,
  onDeleteSize,
  dirty = false,
}: {
  rows: Row[];
  onChange: (rows: Row[]) => void;
  productName: string;
  /** Existing sizes' prices can't change (published product, no price permission). */
  priceLocked: boolean;
  /** Adding a size carries a price, so it follows the same rule. */
  canAdd: boolean;
  /** A saved product, with catalog.delete: deletes one saved size for good. Resolves to the refusal, or null once it is gone. */
  onDeleteSize?: (variantId: string) => Promise<string | null>;
  /** Unsaved changes in the form: save them before deleting a size. */
  dirty?: boolean;
}) {
  const [confirm, setConfirm] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function deleteSize(r: Row) {
    if (!onDeleteSize || !r.id) return;
    setBusy(true);
    setError(undefined);
    try {
      const refused = await onDeleteSize(r.id);
      if (refused) return setError(refused);
      setConfirm(null);
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  const set = (key: string, patch: Partial<Row>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const taken = new Set(rows.map((r) => r.sku.toUpperCase()).filter(Boolean));

  return (
    <div>
      <div className="space-y-4">
        {rows.map((r, i) => {
          const n = i + 1;
          // Built from the position, not the row's key: keys come from a counter that differs between the server's render
          // and the browser's, which gave the server-rendered row an id the next new row could repeat (a label then pointed at the wrong size).
          const id = `size-${n}`;
          const locked = priceLocked && !!r.id;
          const suggestion = suggestSku(productName || "Product", r.name, taken);
          return (
            <fieldset
              key={r.key}
              aria-label={`Size ${n}`}
              className={`rounded-[10px] border p-4 ${r.archived ? "border-line bg-surface opacity-80" : "border-line bg-surface"}`}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  Size {n}
                  {r.archived && <span className="ml-2 font-normal text-fg-2">Archived</span>}
                </p>
                <div className="flex items-center gap-2">
                  {onDeleteSize && r.id && !r.deleteBlock && !dirty && (
                    <Button type="button" variant="ghost" className="h-11" onClick={() => (setError(undefined), setConfirm(r))}>
                      Delete size
                    </Button>
                  )}
                  {r.id && r.hasHistory ? (
                    r.archived ? (
                      <Button type="button" variant="outline" className="h-11" onClick={() => set(r.key, { archived: false })}>
                        Restore
                      </Button>
                    ) : (
                      <Button type="button" variant="outline" className="h-11" onClick={() => set(r.key, { archived: true })}>
                        Archive
                      </Button>
                    )
                  ) : (
                    rows.length > 1 && (
                      <Button type="button" variant="outline" className="h-11" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>
                        Remove
                      </Button>
                    )
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="col-span-2 sm:col-span-1">
                  <Label htmlFor={`${id}-name`}>{rows.length === 1 ? "Size name (optional)" : "Size name"}</Label>
                  <Input
                    id={`${id}-name`}
                    value={r.name}
                    maxLength={60}
                    placeholder={rows.length === 1 ? "Only needed for more than one size" : "e.g. Small"}
                    onChange={(e) => set(r.key, { name: e.target.value })}
                  />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <Label htmlFor={`${id}-sku`}>SKU</Label>
                  <Input
                    id={`${id}-sku`}
                    value={r.sku}
                    maxLength={40}
                    disabled={r.skuLocked}
                    placeholder={suggestion}
                    className="t-id"
                    onChange={(e) => set(r.key, { sku: e.target.value })}
                  />
                  <p className="mt-1 text-[12px] text-fg-2">
                    {r.skuLocked ? "In use, so it can't change." : r.id ? "Can change until stock moves." : "Leave blank to use the suggestion."}
                  </p>
                </div>
                <div>
                  <Label htmlFor={`${id}-price`}>Price (S$)</Label>
                  <Input
                    id={`${id}-price`}
                    value={r.price}
                    inputMode="decimal"
                    disabled={locked}
                    placeholder="85.00"
                    className="tabular"
                    onChange={(e) => set(r.key, { price: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor={`${id}-compare`}>Compare-at price (S$)</Label>
                  <Input
                    id={`${id}-compare`}
                    value={r.compare}
                    inputMode="decimal"
                    disabled={locked}
                    placeholder="Optional"
                    className="tabular"
                    onChange={(e) => set(r.key, { compare: e.target.value })}
                  />
                </div>
                <div>
                  <Label htmlFor={`${id}-low`}>Low-stock number</Label>
                  <Input
                    id={`${id}-low`}
                    value={r.threshold}
                    inputMode="numeric"
                    className="tabular"
                    onChange={(e) => set(r.key, { threshold: e.target.value })}
                  />
                </div>
                {r.id ? (
                  <div className="col-span-2 sm:col-span-3">
                    <p data-onhand className="text-[14px]">
                      On hand {r.onHand}
                      <span className="text-fg-2">
                        {" "}
                        · reserved {r.reserved} · available {r.onHand - r.reserved}
                      </span>
                    </p>
                  </div>
                ) : (
                  <div>
                    <Label htmlFor={`${id}-open`}>Opening stock</Label>
                    <Input
                      id={`${id}-open`}
                      value={r.opening}
                      inputMode="numeric"
                      placeholder="0"
                      className="tabular"
                      onChange={(e) => set(r.key, { opening: e.target.value })}
                    />
                  </div>
                )}
              </div>
            </fieldset>
          );
        })}
      </div>
      {canAdd ? (
        <Button type="button" variant="outline" className="mt-4 h-11" onClick={() => onChange([...rows, blankRow()])} disabled={rows.length >= 20}>
          <Plus aria-hidden />
          Add size
        </Button>
      ) : (
        <p className="mt-4 text-[13px] text-fg-2">{PRICE_NOTE}</p>
      )}
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        {confirm && (
          <DialogContent title={`Delete ${confirm.name}?`} description="Its stock and stock history go for good.">
            {error && <Alert className="mb-3">{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="h-11" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button type="button" variant="danger" className="h-11" disabled={busy} onClick={() => deleteSize(confirm)}>
                {busy ? "Deleting…" : "Delete size"}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
