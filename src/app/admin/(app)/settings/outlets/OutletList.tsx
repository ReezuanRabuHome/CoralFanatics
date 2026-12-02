"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Pencil, Plus } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { DAYS, storeAddress, storeHoursLines, type Day, type OpeningHours } from "@/lib/stores";
import { useHydrated } from "@/lib/use-hydrated";
import { closeOutletAction, createOutletAction, reopenOutletAction, updateOutletAction } from "@/modules/outlets/actions";

type Row = {
  id: string;
  name: string;
  shortName: string;
  slug: string;
  addressLines: string[];
  postalCode: string;
  hours: OpeningHours;
  sortOrder: number;
  active: boolean;
  corals: number;
  sizes: number;
};

const BLANK: Omit<Row, "id" | "slug" | "sortOrder" | "active" | "corals" | "sizes"> = {
  name: "",
  shortName: "",
  addressLines: [],
  postalCode: "",
  hours: Object.fromEntries(DAYS.map((d) => [d, { opens: "12:00", closes: "20:00" }])) as OpeningHours,
};

/** The add and edit form: name, short name, address, postal code and the hours of each day (or closed). */
function OutletForm({
  initial,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial: typeof BLANK & { sortOrder?: number };
  submitLabel: string;
  pending: boolean;
  error?: string;
  onSubmit: (data: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [open, setOpen] = useState<Record<Day, boolean>>(() => Object.fromEntries(DAYS.map((d) => [d, !!initial.hours[d]])) as Record<Day, boolean>);
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const text = (k: string) => String(f.get(k) ?? "");
        onSubmit({
          name: text("name"),
          shortName: text("shortName"),
          addressLines: text("addressLines"),
          postalCode: text("postalCode"),
          hours: Object.fromEntries(DAYS.map((d) => [d, open[d] ? { opens: text(`${d}-opens`), closes: text(`${d}-closes`) } : null])),
          ...(initial.sortOrder !== undefined ? { sortOrder: Number(text("sortOrder")) } : {}),
        });
      }}
    >
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="outlet-name">Name</Label>
          <Input id="outlet-name" name="name" required maxLength={60} defaultValue={initial.name} autoComplete="off" placeholder="Changi Road (Hexacube)" />
        </div>
        <div>
          <Label htmlFor="outlet-short">Short name</Label>
          <Input
            id="outlet-short"
            name="shortName"
            required
            maxLength={24}
            defaultValue={initial.shortName}
            autoComplete="off"
            aria-describedby="outlet-short-hint"
            placeholder="Changi Road"
          />
          <p id="outlet-short-hint" className="mt-1 text-[13px] text-fg-2">
            What shoppers read: &ldquo;At Changi Road&rdquo;.
          </p>
        </div>
      </div>
      <div>
        <Label htmlFor="outlet-address">Street address</Label>
        <textarea
          id="outlet-address"
          name="addressLines"
          rows={2}
          defaultValue={initial.addressLines.join("\n")}
          aria-describedby="outlet-address-hint"
          className="w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg focus:border-focus focus:outline-none"
        />
        <p id="outlet-address-hint" className="mt-1 text-[13px] text-fg-2">
          One line each, up to 3, without &ldquo;Singapore&rdquo; and the postal code.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="outlet-postal">Postal code</Label>
          <Input id="outlet-postal" name="postalCode" inputMode="numeric" maxLength={6} defaultValue={initial.postalCode} className="tabular" />
        </div>
        {initial.sortOrder !== undefined && (
          <div>
            <Label htmlFor="outlet-order">Position in lists</Label>
            <Input id="outlet-order" name="sortOrder" type="number" min={0} max={1000} defaultValue={initial.sortOrder} className="tabular" />
          </div>
        )}
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[14px] font-medium">Opening hours (Singapore time)</legend>
        <div className="divide-y divide-line rounded-[6px] border border-line">
          {DAYS.map((d) => (
            <div key={d} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
              <label className="flex min-h-11 w-36 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5 accent-[var(--color-accent)]"
                  checked={open[d]}
                  onChange={(e) => setOpen({ ...open, [d]: e.target.checked })}
                />
                {d}
              </label>
              {open[d] ? (
                <span className="flex items-center gap-2">
                  <Input
                    type="time"
                    name={`${d}-opens`}
                    aria-label={`${d} opens`}
                    defaultValue={initial.hours[d]?.opens ?? "12:00"}
                    className="w-[7.5rem] tabular"
                  />
                  <span aria-hidden>to</span>
                  <Input
                    type="time"
                    name={`${d}-closes`}
                    aria-label={`${d} closes`}
                    defaultValue={initial.hours[d]?.closes ?? "20:00"}
                    className="w-[7.5rem] tabular"
                  />
                </span>
              ) : (
                <span className="text-fg-2">Closed</span>
              )}
            </div>
          ))}
        </div>
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" className="h-11" disabled={pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function OutletList({ outlets }: { outlets: Row[] }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Row>();
  const [closing, setClosing] = useState<Row>();
  /** A saved edit's warning: collections booked at a time the new hours no longer offer. */
  const [warning, setWarning] = useState<string>();

  function run(fn: () => Promise<{ ok: boolean; error?: string; warning?: string }>, after?: () => void) {
    setError(undefined);
    setWarning(undefined);
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) return setError(r.error);
        if (r.warning) setWarning(r.warning);
        after?.();
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  const dialogOpen = adding || !!editing || !!closing;
  return (
    <div className="mt-6" data-hydrates="" data-ready={ready ? "true" : undefined}>
      <Button type="button" size="lg" onClick={() => (setError(undefined), setAdding(true))}>
        <Plus aria-hidden /> Add outlet
      </Button>
      <div aria-live="polite" className="mt-4">
        {error && !dialogOpen && <Alert>{error}</Alert>}
        {warning && (
          <Alert tone="info" data-hours-warning="">
            Saved. {warning}
          </Alert>
        )}
      </div>
      <ul className="mt-4 divide-y divide-line rounded-[10px] border border-line bg-surface-2" aria-label="Outlets">
        {outlets.map((o) => (
          <li key={o.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3" data-outlet={o.slug}>
            <div className="min-w-0 flex-1 basis-64">
              <p className="font-semibold">
                {o.name}
                {!o.active && <span className="ml-2 font-normal text-attention">Closed</span>}
              </p>
              <p className="text-[14px] text-fg-2">{storeAddress(o)}</p>
              <p className="text-[14px] text-fg-2">{storeHoursLines(o).join(". ")}</p>
              <p className="mt-1 text-[13px] text-fg-2">
                {o.corals} {o.corals === 1 ? "coral" : "corals"}, stock of {o.sizes} {o.sizes === 1 ? "size" : "sizes"}
              </p>
            </div>
            <div className="flex flex-wrap gap-1">
              <Button type="button" variant="ghost" className="h-11" aria-label={`Edit ${o.name}`} onClick={() => (setError(undefined), setEditing(o))}>
                <Pencil aria-hidden /> Edit
              </Button>
              {o.active ? (
                <Button type="button" variant="danger" className="h-11" aria-label={`Close ${o.name}`} onClick={() => (setError(undefined), setClosing(o))}>
                  Close outlet
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  aria-label={`Reopen ${o.name}`}
                  disabled={pending}
                  onClick={() => run(() => reopenOutletAction({ id: o.id }))}
                >
                  Reopen
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      <Dialog open={adding} onOpenChange={(v) => !v && (setAdding(false), setError(undefined))}>
        {adding && (
          <DialogContent title="Add an outlet" className="max-h-[calc(100dvh-2rem)] max-w-[640px] overflow-y-auto">
            <OutletForm
              initial={BLANK}
              submitLabel="Add outlet"
              pending={pending}
              error={error}
              onCancel={() => setAdding(false)}
              onSubmit={(data) =>
                run(
                  () => createOutletAction(data),
                  () => setAdding(false),
                )
              }
            />
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={!!editing} onOpenChange={(v) => !v && (setEditing(undefined), setError(undefined))}>
        {editing && (
          <DialogContent title={`Edit ${editing.name}`} className="max-h-[calc(100dvh-2rem)] max-w-[640px] overflow-y-auto">
            <OutletForm
              initial={editing}
              submitLabel="Save"
              pending={pending}
              error={error}
              onCancel={() => setEditing(undefined)}
              onSubmit={(data) =>
                run(
                  () => updateOutletAction({ id: editing.id, ...data }),
                  () => setEditing(undefined),
                )
              }
            />
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={!!closing} onOpenChange={(v) => !v && (setClosing(undefined), setError(undefined))}>
        {closing && (
          <DialogContent
            title={`Close ${closing.name}?`}
            description="Shoppers stop seeing it and can't collect there. Its history stays. You can reopen it later."
          >
            {error && <Alert className="mb-3">{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="h-11" onClick={() => setClosing(undefined)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                className="h-11"
                disabled={pending}
                onClick={() =>
                  run(
                    () => closeOutletAction({ id: closing.id }),
                    () => setClosing(undefined),
                  )
                }
              >
                Close outlet
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
