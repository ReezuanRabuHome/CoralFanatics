"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Plus, X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { receiveStockAction } from "@/modules/inventory/actions";
import { useHydrated } from "@/lib/use-hydrated";

/** A size (by its id), with what each outlet holds now. */
type Size = { id: string; product: string; size: string; sku: string; onHandAt: Record<string, number> };
const WHOLE = /^\d{1,6}$/;
const MAX_SHOWN = 6;

/**
 * A delivery at one outlet: choose the outlet, search for sizes, add them, type how many arrived, one reference,
 * Receive. All of it is saved together or not at all. A size the outlet never held gets its stock row there.
 */
export function ReceiveForm({ sizes, outlets }: { sizes: Size[]; outlets: { id: string; name: string }[] }) {
  const router = useRouter();
  const ready = useHydrated();
  const uid = useId();
  const [outletId, setOutletId] = useState(outlets[0]?.id ?? "");
  const outletName = outlets.find((o) => o.id === outletId)?.name ?? "";
  const onHand = (s: Size) => s.onHandAt[outletId] ?? 0;
  const [search, setSearch] = useState("");
  const [lines, setLines] = useState<{ id: string; quantity: string }[]>([]);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const byId = new Map(sizes.map((s) => [s.id, s]));
  const added = new Set(lines.map((l) => l.id));
  const text = search.trim().toLowerCase();
  const matches = text ? sizes.filter((s) => !added.has(s.id) && `${s.product} ${s.size} ${s.sku}`.toLowerCase().includes(text)) : [];

  const add = (id: string) => {
    setLines((l) => [...l, { id, quantity: "" }]);
    setSearch("");
    setDone(null);
  };

  async function receive(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (lines.length === 0) return setError("Add at least one size.");
    const bad = lines.find((l) => !WHOLE.test(l.quantity) || Number(l.quantity) < 1);
    if (bad) {
      const s = byId.get(bad.id)!;
      return setError(`Enter how many ${s.product}, ${s.size} arrived (a whole number, 1 or more).`);
    }
    setBusy(true);
    try {
      const r = await receiveStockAction({
        outletId,
        lines: lines.map((l) => ({ variantId: l.id, quantity: Number(l.quantity) })),
        reference: reference.trim() || undefined,
        note: note.trim() || undefined,
      });
      if (!r.ok) return setError(r.error);
      setDone(`Received ${r.lines} ${r.lines === 1 ? "size" : "sizes"} at ${outletName}.`);
      setLines([]);
      setReference("");
      setNote("");
      router.refresh();
    } catch {
      setError("Something went wrong. Check the history before trying again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={receive} noValidate data-hydrates="" data-ready={ready ? "true" : undefined} className="mt-6 space-y-6">
      <div aria-live="polite" className="space-y-3">
        {error && <Alert>{error}</Alert>}
        {done && <Alert tone="success">{done}</Alert>}
      </div>

      <section className="rounded-[10px] border border-line bg-surface-2 p-4">
        <Label htmlFor={`${uid}-outlet`}>Arrived at</Label>
        <select
          id={`${uid}-outlet`}
          value={outletId}
          onChange={(e) => setOutletId(e.target.value)}
          className="h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none"
        >
          {outlets.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </section>

      <section className="rounded-[10px] border border-line bg-surface-2 p-4">
        <Label htmlFor={`${uid}-search`}>Search sizes</Label>
        <Input
          id={`${uid}-search`}
          value={search}
          placeholder="Product, size or SKU"
          autoComplete="off"
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            // Enter in the search box adds the first match; it must not submit the delivery.
            if (e.key === "Enter") {
              e.preventDefault();
              if (matches[0]) add(matches[0].id);
            }
          }}
        />
        {text && (
          <ul className="mt-2 divide-y divide-line rounded-[6px] border border-line" aria-label="Matching sizes">
            {matches.slice(0, MAX_SHOWN).map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => add(s.id)}
                  aria-label={`Add ${s.product}, ${s.size}`}
                  className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-3"
                >
                  <Plus className="size-4 shrink-0 text-gold-text" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">
                      {s.product}, {s.size}
                    </span>
                    <span className="block text-[13px] text-fg-2">
                      {s.sku} · {onHand(s)} on hand at {outletName}
                    </span>
                  </span>
                </button>
              </li>
            ))}
            {matches.length === 0 && <li className="px-3 py-3 text-fg-2">No sizes match “{search.trim()}”, or they are already added.</li>}
            {matches.length > MAX_SHOWN && <li className="px-3 py-2 text-[13px] text-fg-2">{matches.length - MAX_SHOWN} more. Type more to narrow it down.</li>}
          </ul>
        )}
      </section>

      {lines.length > 0 && (
        <ul aria-label="Sizes in this delivery" className="space-y-3">
          {lines.map((l, i) => {
            const s = byId.get(l.id)!;
            return (
              <li key={l.id} className="rounded-[10px] border border-line bg-surface-2 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold">
                      {s.product}, {s.size}
                    </p>
                    <p className="text-[13px] text-fg-2">
                      {s.sku} · {onHand(s)} on hand at {outletName} now
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${s.product}, ${s.size}`}
                    onClick={() => setLines((all) => all.filter((x) => x.id !== l.id))}
                    className="-m-1 grid size-11 shrink-0 place-items-center rounded-[6px] text-fg-2 hover:bg-surface-3 hover:text-fg"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </div>
                <div className="mt-2">
                  <Label htmlFor={`${uid}-q${i}`}>Quantity received</Label>
                  <Input
                    id={`${uid}-q${i}`}
                    value={l.quantity}
                    inputMode="numeric"
                    autoComplete="off"
                    className="max-w-40"
                    onChange={(e) => setLines((all) => all.map((x) => (x.id === l.id ? { ...x, quantity: e.target.value } : x)))}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <section className="space-y-4 rounded-[10px] border border-line bg-surface-2 p-4">
        <div>
          <Label htmlFor={`${uid}-ref`}>Reference (optional)</Label>
          <Input id={`${uid}-ref`} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
          <p className="mt-1.5 text-[13px] text-fg-2">For example the supplier invoice number.</p>
        </div>
        <div>
          <Label htmlFor={`${uid}-note`}>Note (optional)</Label>
          <Input id={`${uid}-note`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
      </section>

      <Button type="submit" size="lg" className="h-12 w-full sm:w-auto" disabled={busy}>
        {busy ? "Receiving…" : "Receive"}
      </Button>
    </form>
  );
}
