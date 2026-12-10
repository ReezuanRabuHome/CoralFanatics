"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { ArrowLeft, ArrowRight, ChevronLeft, Copy, Trash2 } from "lucide-react";
import { mediaUrl } from "@/components/admin/CoralCard";
import { PhotoPicker } from "@/components/admin/PhotoPicker";
import { SpecimenStatusPill } from "@/components/StatusBadge";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatPrice, parseDollars } from "@/lib/money";
import {
  addCoralPhotosAction,
  changeCoralStatusAction,
  deleteCoralPhotoAction,
  discardDraftAction,
  duplicateCoralAction,
  reorderCoralPhotosAction,
  setPhotoAltTextAction,
  updateCoralAction,
} from "@/modules/livestock/actions";
import type { CoralAction, SpecimenStatus } from "@/modules/livestock/transitions";
import { ACTION_FAILED } from "@/lib/action-failed";
import { CoralDangerZone } from "./CoralDangerZone";
import { MoveToOutlet } from "./MoveToOutlet";

type Coral = {
  code: string;
  /** Why this coral can't be deleted, or null. */
  deleteBlock: string | null;
  status: SpecimenStatus;
  priceCents: number;
  sizeNote: string | null;
  notes: string | null;
  unavailableReason: string | null;
  firstPublishedAt: Date | null;
  soldChannel: string | null;
  soldPriceCents: number | null;
  reservedBy: string | null;
  reservedUntil: Date | null;
  soldOrder: string | null;
  outlet: { id: string; name: string };
  species: { id: string; name: string; scientificName: string | null };
  images: { id: string; keyBase: string; altText: string; isPrimary: boolean }[];
  history: { at: Date; label: string; by: string }[];
};
type Ask =
  | { kind: "sold" }
  | { kind: "unavailable" }
  | { kind: "undo"; action: "undoSale" | "undoLost" }
  | { kind: "duplicate" }
  | { kind: "discard" }
  | { kind: "alt"; imageId: string; altText: string };

const REASONS = [
  ["HOLD", "Hold for a customer"],
  ["QUARANTINE", "Quarantine"],
  ["LOST", "Lost (died)"],
  ["NOT_FOR_SALE", "Not for sale"],
] as const;
const when = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(new Date(d));
const dollars = (c: number) => (c / 100).toFixed(2);

export function CoralDetail({
  coral: c,
  allowed,
  editable,
  canEditPrice,
  canSetSalePrice,
  outlets,
  canMove,
  canDelete,
}: {
  coral: Coral;
  /** The open outlets, for "Move to outlet". */
  outlets: { id: string; name: string }[];
  /** May move the piece (livestock.status). */
  canMove: boolean;
  /** May delete for good (catalog.delete). */
  canDelete: boolean;
  allowed: Record<CoralAction, boolean>;
  editable: boolean;
  canEditPrice: boolean;
  /** May record an in-store sale at another price than the coral's (catalog.price). */
  canSetSalePrice: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [ask, setAsk] = useState<Ask>();
  const [uploads, setUploads] = useState<{ ids: string[]; busy: boolean }>({ ids: [], busy: false });
  const [pickerKey, setPickerKey] = useState(0);
  const onPhotos = useCallback((ids: string[], busy: boolean) => setUploads({ ids, busy }), []);

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, done: string, after?: (r: { ok: true } & Record<string, unknown>) => void) {
    setError(undefined);
    setStatus(undefined);
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) return setError(r.error);
        setAsk(undefined);
        setStatus(done);
        after?.(r as { ok: true } & Record<string, unknown>);
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }
  const act = (action: CoralAction, extra: Record<string, unknown> = {}, done = "Saved.") =>
    run(() => changeCoralStatusAction({ code: c.code, action, ...extra }), done);

  function saveDetails(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const input: Record<string, unknown> = { code: c.code, sizeNote: String(f.get("size") ?? ""), notes: String(f.get("notes") ?? "") };
    if (canEditPrice) {
      const cents = parseDollars(String(f.get("price") ?? ""));
      if (cents === null) return setError("Enter the price in dollars, e.g. 85 or 85.50.");
      input.priceCents = cents;
    }
    run(() => updateCoralAction(input), "Saved.");
  }

  function confirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ask) return;
    const f = new FormData(e.currentTarget);
    if (ask.kind === "sold") {
      const note = String(f.get("note") ?? "") || undefined;
      if (!canSetSalePrice) return act("markSoldInStore", { note }, `${c.code} is sold.`);
      const cents = parseDollars(String(f.get("paid") ?? ""));
      if (cents === null) return setError("Enter the price paid in dollars.");
      return act("markSoldInStore", { salePriceCents: cents, note }, `${c.code} is sold.`);
    }
    if (ask.kind === "unavailable") return act("markUnavailable", { reason: f.get("reason") }, `${c.code} is unavailable.`);
    if (ask.kind === "undo") return act(ask.action, { note: String(f.get("why") ?? "") }, `${c.code} is available again.`);
    if (ask.kind === "duplicate") {
      const cents = parseDollars(String(f.get("price") ?? ""));
      if (cents === null) return setError("Enter the price in dollars.");
      return run(
        () => duplicateCoralAction({ code: c.code, priceCents: cents, uploadIds: [] }),
        "Copy created.",
        (r) => router.push(`/admin/livestock/${r.code as string}`),
      );
    }
    if (ask.kind === "discard")
      return run(
        () => discardDraftAction({ code: c.code }),
        "Draft discarded.",
        () => router.push("/admin/livestock?status=DRAFT"),
      );
    if (ask.kind === "alt") return run(() => setPhotoAltTextAction({ imageId: ask.imageId, altText: String(f.get("alt") ?? "") }), "Photo description saved.");
  }

  const order = c.images.map((i) => i.id);
  const move = (i: number, d: -1 | 1) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    run(() => reorderCoralPhotosAction({ code: c.code, imageIds: next }), "Photos reordered.");
  };

  return (
    <div className="mx-auto max-w-[1100px]">
      <Link href="/admin/livestock" className="inline-flex items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Livestock
      </Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">
            {c.species.name} <span className="t-id align-middle text-[15px] text-fg-2">{c.code}</span>
          </h1>
          {c.species.scientificName && <p className="latin mt-1 text-fg-2">{c.species.scientificName}</p>}
        </div>
        <div data-testid="coral-status" className="flex items-center gap-2">
          <SpecimenStatusPill status={c.status} variant="admin" />
          {c.unavailableReason && <span className="text-[13px] text-fg-2">{REASONS.find((r) => r[0] === c.unavailableReason)?.[1]}</span>}
        </div>
      </div>

      <div className="mt-4 space-y-3" aria-live="polite">
        {error && !ask && <Alert>{error}</Alert>}
        {status && (
          <Alert tone="success" role="status">
            {status}
          </Alert>
        )}
        {c.status === "RESERVED" && (
          <Alert tone="info">
            In a customer&apos;s checkout: order {c.reservedBy}
            {c.reservedUntil ? `, held until ${when(c.reservedUntil)}` : ""}. It can&apos;t be changed until the checkout ends.
          </Alert>
        )}
        {c.status === "SOLD" && c.soldPriceCents !== null && (
          <Alert tone="info">
            Sold {c.soldChannel === "ONLINE" ? "online" : "in store"} for {formatPrice(c.soldPriceCents)}
            {c.soldOrder ? <>, order {c.soldOrder}</> : null}.
          </Alert>
        )}
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        {allowed.publish && (
          <Button disabled={pending} onClick={() => act("publish", {}, `${c.code} is on sale.`)}>
            Publish
          </Button>
        )}
        {allowed.markSoldInStore && (
          <Button disabled={pending} onClick={() => setAsk({ kind: "sold" })}>
            Mark sold in store
          </Button>
        )}
        {allowed.makeAvailable && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => act("makeAvailable", {}, c.firstPublishedAt ? `${c.code} is available.` : `${c.code} is back in drafts.`)}
          >
            {/* A coral that was never published goes back to draft; only Publish puts it on sale. */}
            {c.firstPublishedAt ? "Make available" : "Back to draft"}
          </Button>
        )}
        {allowed.markUnavailable && (
          <Button variant="outline" disabled={pending} onClick={() => setAsk({ kind: "unavailable" })}>
            Mark unavailable
          </Button>
        )}
        {allowed.unpublish && (
          <Button variant="outline" disabled={pending} onClick={() => act("unpublish", {}, `${c.code} is back to draft.`)}>
            Unpublish
          </Button>
        )}
        {allowed.undoSale && (
          <Button variant="danger" disabled={pending} onClick={() => setAsk({ kind: "undo", action: "undoSale" })}>
            Undo sale
          </Button>
        )}
        {allowed.undoLost && (
          <Button variant="danger" disabled={pending} onClick={() => setAsk({ kind: "undo", action: "undoLost" })}>
            Restore lost coral
          </Button>
        )}
        {editable && (
          <Button variant="ghost" disabled={pending} onClick={() => setAsk({ kind: "duplicate" })}>
            <Copy aria-hidden />
            Duplicate as new coral
          </Button>
        )}
        {allowed.discard && (
          <Button variant="ghost" disabled={pending} onClick={() => setAsk({ kind: "discard" })}>
            <Trash2 aria-hidden />
            Discard draft
          </Button>
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-3">
          <Card>
            <CardHeader>
              <CardTitle>Photos</CardTitle>
            </CardHeader>
            <div className="p-4">
              {c.images.length === 0 && <p className="mb-3 text-fg-2">No photos yet. Publishing needs at least one.</p>}
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {c.images.map((img, i) => (
                  <li key={img.id} className="overflow-hidden rounded-[10px] border border-line bg-surface-2">
                    <div className="relative aspect-square bg-[#06090b]">
                      {/* eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route */}
                      <img src={mediaUrl(img.keyBase, 600)} alt={img.altText} className="size-full object-cover" />
                      {img.isPrimary && <span className="absolute top-2 left-2 rounded-[6px] bg-surface/90 px-2 py-0.5 text-[12px]">Main photo</span>}
                    </div>
                    {editable && (
                      <div className="flex flex-wrap gap-1 p-2">
                        <Button variant="ghost" size="sm" aria-label={`Move photo ${i + 1} left`} disabled={pending || i === 0} onClick={() => move(i, -1)}>
                          <ArrowLeft aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Move photo ${i + 1} right`}
                          disabled={pending || i === c.images.length - 1}
                          onClick={() => move(i, 1)}
                        >
                          <ArrowRight aria-hidden />
                        </Button>
                        <Button variant="ghost" size="sm" disabled={pending} onClick={() => setAsk({ kind: "alt", imageId: img.id, altText: img.altText })}>
                          Describe
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Delete photo ${i + 1}`}
                          disabled={pending}
                          onClick={() => run(() => deleteCoralPhotoAction({ imageId: img.id }), "Photo deleted.")}
                        >
                          <Trash2 aria-hidden />
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {editable && c.images.length < 8 && (
                <div className="mt-4 space-y-3">
                  <PhotoPicker key={pickerKey} max={8} existing={c.images.length} onChange={onPhotos} />
                  {uploads.ids.length > 0 && (
                    <Button
                      disabled={pending || uploads.busy}
                      onClick={() =>
                        run(
                          () => addCoralPhotosAction({ code: c.code, uploadIds: uploads.ids }),
                          "Photos added.",
                          () => setPickerKey((k) => k + 1),
                        )
                      }
                    >
                      Add {uploads.ids.length} photo{uploads.ids.length === 1 ? "" : "s"}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </Card>
        </div>

        <div className="space-y-6 lg:col-span-2">
          <MoveToOutlet code={c.code} outlet={c.outlet} outlets={outlets} canMove={canMove} />
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <form onSubmit={saveDetails} className="space-y-4 p-4">
              <div>
                <Label htmlFor="price">Price (S$)</Label>
                <Input id="price" name="price" inputMode="decimal" defaultValue={dollars(c.priceCents)} disabled={!canEditPrice} className="tabular" />
                {editable && !canEditPrice && <p className="mt-1.5 text-[13px] text-fg-2">Ask the Owner to change prices.</p>}
              </div>
              <div>
                <Label htmlFor="size">Approximate size</Label>
                <Input id="size" name="size" maxLength={40} defaultValue={c.sizeNote ?? ""} disabled={!editable} />
              </div>
              <div>
                <Label htmlFor="notes">Notes for this piece</Label>
                <Input id="notes" aria-describedby="notes-hint" name="notes" maxLength={500} defaultValue={c.notes ?? ""} disabled={!editable} />
                <p id="notes-hint" className="mt-1.5 text-[13px] text-fg-2">
                  Shown on the shop.
                </p>
              </div>
              {editable && (
                <Button type="submit" variant="outline" disabled={pending}>
                  Save details
                </Button>
              )}
            </form>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>History</CardTitle>
            </CardHeader>
            {c.history.length === 0 ? (
              <p className="p-4 text-fg-2">No changes recorded yet.</p>
            ) : (
              <ol className="divide-y divide-line">
                {c.history.map((h, i) => (
                  <li key={i} className="px-4 py-2.5">
                    <p>{h.label}</p>
                    <p className="text-[12px] text-fg-2">
                      {when(h.at)} · {h.by}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Card>
          {canDelete && c.firstPublishedAt !== null && <CoralDangerZone code={c.code} deleteBlock={c.deleteBlock} />}
        </div>
      </div>

      <Dialog open={!!ask} onOpenChange={(o) => !o && (setAsk(undefined), setError(undefined))}>
        {ask && (
          <DialogContent
            title={
              ask.kind === "sold"
                ? `Mark ${c.code} as sold in store?`
                : ask.kind === "unavailable"
                  ? `Mark ${c.code} as unavailable?`
                  : ask.kind === "undo"
                    ? ask.action === "undoSale"
                      ? `Undo the in-store sale of ${c.code}?`
                      : `Restore ${c.code}?`
                    : ask.kind === "duplicate"
                      ? "Duplicate as a new coral"
                      : ask.kind === "discard"
                        ? `Discard draft ${c.code}?`
                        : "Describe this photo"
            }
            description={
              ask.kind === "sold"
                ? "It comes off the shop straight away. Only an Owner can undo this."
                : ask.kind === "undo"
                  ? "It goes back on sale with the same ID. The history keeps a record."
                  : ask.kind === "duplicate"
                    ? "Same species, new photos and a new ID. It starts as a draft."
                    : ask.kind === "discard"
                      ? "The draft and its photos are deleted. Its ID is never reused."
                      : ask.kind === "alt"
                        ? "Shown to people using screen readers, e.g. “Top view under blue light”."
                        : undefined
            }
          >
            <form onSubmit={confirm} className="space-y-4">
              {error && <Alert>{error}</Alert>}
              {ask.kind === "sold" && (
                <>
                  <div>
                    <Label htmlFor="paid">Price paid (S$)</Label>
                    <Input
                      id="paid"
                      name="paid"
                      inputMode="decimal"
                      defaultValue={dollars(c.priceCents)}
                      className="tabular"
                      disabled={!canSetSalePrice}
                      aria-describedby={canSetSalePrice ? undefined : "paid-hint"}
                    />
                    {!canSetSalePrice && (
                      <p id="paid-hint" className="mt-1.5 text-[13px] text-fg-2">
                        Sold at the listed price. Ask the Owner to record a different price.
                      </p>
                    )}
                  </div>
                  <div>
                    <Label htmlFor="note">Note (optional)</Label>
                    <Input id="note" name="note" maxLength={300} />
                  </div>
                </>
              )}
              {ask.kind === "unavailable" && (
                <fieldset className="space-y-2">
                  <legend className="mb-1 font-medium">Reason</legend>
                  {REASONS.map(([value, label]) => (
                    <label key={value} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="reason"
                        value={value}
                        required
                        defaultChecked={value === "HOLD"}
                        className="size-4 accent-[var(--color-accent)]"
                      />
                      {label}
                    </label>
                  ))}
                  <p className="text-[13px] text-fg-2">“Lost” can only be reversed by an Owner.</p>
                </fieldset>
              )}
              {ask.kind === "undo" && (
                <div>
                  <Label htmlFor="why">Why are you undoing this?</Label>
                  <Input id="why" name="why" required maxLength={300} />
                </div>
              )}
              {ask.kind === "duplicate" && (
                <div>
                  <Label htmlFor="dup-price">Price (S$)</Label>
                  <Input id="dup-price" name="price" inputMode="decimal" defaultValue={dollars(c.priceCents)} className="tabular" />
                </div>
              )}
              {ask.kind === "alt" && (
                <div>
                  <Label htmlFor="alt">Description</Label>
                  <Input id="alt" name="alt" required maxLength={200} defaultValue={ask.altText} />
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setAsk(undefined)}>
                  Cancel
                </Button>
                <Button type="submit" variant={ask.kind === "discard" || ask.kind === "undo" ? "danger" : "primary"} disabled={pending}>
                  {ask.kind === "sold"
                    ? "Mark sold"
                    : ask.kind === "unavailable"
                      ? "Mark unavailable"
                      : ask.kind === "undo"
                        ? ask.action === "undoSale"
                          ? "Undo sale"
                          : "Restore"
                        : ask.kind === "duplicate"
                          ? "Create draft"
                          : ask.kind === "discard"
                            ? "Discard draft"
                            : "Save"}
                </Button>
              </div>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
