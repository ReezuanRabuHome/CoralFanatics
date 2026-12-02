"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import { transferStockAction } from "@/modules/inventory/actions";

export type MoveTarget = {
  inventoryItemId: string;
  productName: string;
  variantName: string;
  outletId: string;
  outletName: string;
  onHand: number;
  reserved: number;
};

const selectClass = "h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none";
const WHOLE = /^\d{1,7}$/;

/** "Move stock" between outlets: to which outlet and how many. What checkouts hold here can't move; the server checks it all again. */
export function MoveStockDialog({ target, outlets }: { target: MoveTarget; outlets: { id: string; name: string }[] }) {
  const router = useRouter();
  const ready = useHydrated();
  const uid = useId();
  const others = outlets.filter((o) => o.id !== target.outletId);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(others[0]?.id ?? "");
  const [quantity, setQuantity] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const movable = Math.max(0, target.onHand - target.reserved);
  if (!others.length) return null;
  const label = `${target.productName}, ${target.variantName}`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!WHOLE.test(quantity) || Number(quantity) < 1) return setError("Enter a quantity of 1 or more.");
    setBusy(true);
    try {
      const r = await transferStockAction({ inventoryItemId: target.inventoryItemId, toOutletId: to, quantity: Number(quantity) });
      if (!r.ok) return setError(r.error);
      const name = others.find((o) => o.id === to)?.name ?? "the other outlet";
      setDone(`Moved ${quantity} to ${name}. ${target.outletName} has ${r.fromOnHand}, ${name} has ${r.toOnHand}.`);
      router.refresh();
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  const id = (n: string) => `${uid}-${n}`;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setTo(others[0]!.id);
          setQuantity("");
          setError(null);
          setDone(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="outline"
          className="h-11"
          aria-label={`Move ${label} from ${target.outletName}`}
          data-hydrates=""
          data-ready={ready ? "true" : undefined}
          disabled={movable === 0}
        >
          Move
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Move stock"
        description={`${label} at ${target.outletName}. ${movable} can move${target.reserved ? `, ${target.reserved} in checkouts` : ""}.`}
      >
        {done ? (
          <div className="space-y-4">
            <Alert tone="success">{done}</Alert>
            <Button className="h-11 w-full" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        ) : (
          <form onSubmit={save} noValidate className="space-y-4">
            {error && <Alert>{error}</Alert>}
            <div>
              <Label htmlFor={id("to")}>To outlet</Label>
              <select id={id("to")} value={to} onChange={(e) => setTo(e.target.value)} className={selectClass}>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor={id("qty")}>Quantity</Label>
              <Input id={id("qty")} value={quantity} inputMode="numeric" autoComplete="off" onChange={(e) => setQuantity(e.target.value)} />
            </div>
            <Button type="submit" className="h-11 w-full" disabled={busy}>
              {busy ? "Moving…" : "Move stock"}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
