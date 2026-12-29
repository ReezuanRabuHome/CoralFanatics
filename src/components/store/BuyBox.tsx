"use client";

import { useState } from "react";
import type { ProductView } from "@/modules/storefront/types";
import { formatPrice } from "@/lib/money";
import { MAX_LINE_QTY } from "@/modules/storefront/bag-lines";
import { policies } from "@/config/placeholders";
import { AddToBagButton, QtyStepper } from "@/components/store/bag";

/** Price, option tiles, quantity and add to bag for quantity-based products. */
export function BuyBox({ p }: { p: ProductView }) {
  const firstInStock = p.variants.find((v) => v.stock > 0) ?? p.variants[0]!;
  const [variantId, setVariantId] = useState(firstInStock.id);
  const [qty, setQty] = useState(1);
  const v = p.variants.find((x) => x.id === variantId)!;
  // "Only N left" when this size's own low-stock number is set and what is left is at or below it.
  // Where this size can be had (outlets design, decision 4): plain words, the outlets' short names.
  const where = v.stockAt.length ? ` at ${v.stockAt.join(", ")}` : "";
  const availability = p.preOrderWait
    ? `Pre-order: ordered in for you, ${p.preOrderWait}.`
    : v.stock <= 0
      ? "Currently sold out."
      : v.lowStockThreshold > 0 && v.stock <= v.lowStockThreshold
        ? `Only ${v.stock} left${where && `,${where}`}.`
        : `In stock${where}.`;

  return (
    <div>
      <p className="tabular text-[28px] font-semibold tracking-[-0.02em]">{formatPrice(v.priceCents)}</p>
      <p className="t-small mt-1 text-fg-2">{availability}</p>
      {p.preOrderWait && <p className="t-small mt-1 text-fg-2">Pre-orders can&apos;t be cancelled once paid. Your whole order is ready when it arrives.</p>}
      <p className="t-small mt-1 text-fg-3">{policies.priceNote}</p>

      {p.variants.length > 1 && (
        <fieldset className="mt-8">
          <legend className="mb-3 text-[17px] font-semibold">{p.isLivestock ? "Size." : "Choose an option."}</legend>
          <div className="grid gap-3">
            {p.variants.map((x) => {
              const on = x.id === variantId;
              return (
                <button
                  key={x.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setVariantId(x.id);
                    setQty(1);
                  }}
                  className={`flex items-center justify-between rounded-xl border px-5 py-4 text-left transition-colors ${on ? "border-accent ring-1 ring-accent" : "border-field hover:border-fg-2"}`}
                >
                  <span className="text-[17px] font-medium">{x.name}</span>
                  <span className="tabular text-[15px] text-fg-2">{x.stock > 0 ? formatPrice(x.priceCents) : "Sold out"}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      <div className="mt-8 hidden items-center gap-3 lg:flex">
        {v.stock > 0 && <QtyStepper value={qty} max={Math.min(v.stock, MAX_LINE_QTY)} onChange={setQty} />}
        <div className="flex-1">
          {v.stock > 0 ? (
            <AddToBagButton line={{ kind: "variant", variantId: v.id, qty }} className="btn btn-primary btn-lg w-full" />
          ) : (
            <button className="btn btn-quiet btn-lg w-full" disabled>
              Sold out
            </button>
          )}
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-3 border-t border-line bg-surface/85 px-5 py-3 backdrop-blur-xl lg:hidden">
        {v.stock > 0 && <QtyStepper value={qty} max={Math.min(v.stock, MAX_LINE_QTY)} onChange={setQty} />}
        <div className="flex-1">
          {v.stock > 0 ? (
            <AddToBagButton line={{ kind: "variant", variantId: v.id, qty }} className="btn btn-primary w-full" />
          ) : (
            <button className="btn btn-quiet w-full" disabled>
              Sold out
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
