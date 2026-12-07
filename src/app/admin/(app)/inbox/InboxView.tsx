"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, useTransition } from "react";
import { mediaUrl } from "@/components/admin/CoralCard";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ACTION_FAILED } from "@/lib/action-failed";
import { cn } from "@/lib/cn";
import { deleteInboxPhotosAction } from "@/modules/media/actions";
import { MAX_DELETE, PHOTOS_PER_ITEM } from "@/modules/media/inbox-rules";
import { InboxUploader } from "./InboxUploader";

export type InboxTile = { id: string; keyBase: string; fileName: string; addedBy: string; added: string; warning: string | null };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The inbox: the uploader, then every photo waiting, oldest first. Tick one or several (several angles of one piece),
 * then make a coral or unique piece, or a product, from them; the ticked order is the photos' order on the item.
 * On a phone the grid is three across and the actions sit in a bar above the menu.
 */
export function InboxView({ photos, savedNote }: { photos: InboxTile[]; savedNote?: string }) {
  const router = useRouter();
  const ready = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [tickedRaw, setTicked] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [pending, start] = useTransition();
  // A photo someone else has just used or deleted drops out of the ticks when the list refreshes.
  const ticked = tickedRaw.filter((id) => photos.some((p) => p.id === id));
  const toggle = (id: string) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t.filter((x) => photos.some((p) => p.id === x)), id]));
  const tooMany = ticked.length > PHOTOS_PER_ITEM;
  const ids = ticked.join(",");

  function remove() {
    setError(undefined);
    start(async () => {
      try {
        const r = await deleteInboxPhotosAction({ ids: ticked });
        if (!r.ok) return setError(r.error);
        const deleted = (r as unknown as { deleted: number }).deleted;
        setNote(
          deleted === ticked.length
            ? `Deleted ${plural(deleted, "photo")}.`
            : `Deleted ${plural(deleted, "photo")}. The others had just been used or deleted by someone else.`,
        );
        setTicked([]);
        setConfirm(false);
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  return (
    <div className="pb-40 lg:pb-24" data-hydrates data-ready={ready ? "true" : undefined}>
      <h1 className="font-heading text-[30px] leading-tight font-medium">Photo inbox</h1>
      <p className="mt-1 max-w-[70ch] text-fg-2">
        Add photos here first, then turn them into corals or products. Everyone who adds items sees the same inbox. Photos stay here until they are used or
        deleted, and the shop never shows them.
      </p>
      <div aria-live="polite" className="mt-4 space-y-3 empty:hidden">
        {savedNote && <Alert tone="success">{savedNote}</Alert>}
        {note && <Alert tone="success">{note}</Alert>}
      </div>

      <InboxUploader />

      <h2 className="mt-8 text-[18px] font-semibold">{photos.length === 0 ? "No photos waiting" : `${plural(photos.length, "photo")} waiting`}</h2>
      {photos.length === 0 ? (
        <p className="mt-1 text-fg-2">Photos you add appear here, oldest first.</p>
      ) : (
        <p className="mt-1 text-[13px] text-fg-2">Oldest first. Tick the photos of one piece in the order you want them; the first is the main photo.</p>
      )}
      <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6" aria-label="Photos in the inbox">
        {photos.map((p) => {
          const n = ticked.indexOf(p.id) + 1;
          return (
            <li key={p.id}>
              <button
                type="button"
                aria-pressed={n > 0}
                aria-label={`${p.fileName}, added by ${p.addedBy} ${p.added}${n ? `, ticked ${n}` : ""}`}
                onClick={() => toggle(p.id)}
                className={cn(
                  "relative block w-full overflow-hidden rounded-[6px] border text-left focus-visible:outline-2 focus-visible:outline-focus",
                  n ? "border-accent ring-2 ring-accent" : "border-line",
                )}
              >
                <span className="block aspect-square bg-[#06090b]">
                  {/* eslint-disable-next-line @next/next/no-img-element -- admin-only photo from the signed-in media route */}
                  <img src={mediaUrl(p.keyBase, 400)} alt="" loading="lazy" className="size-full object-cover" />
                </span>
                <span
                  aria-hidden
                  className={cn(
                    "absolute top-1.5 left-1.5 flex size-7 items-center justify-center rounded-[4px] border text-[13px] font-semibold",
                    n ? "border-accent bg-accent text-accent-fg" : "border-fg/70 bg-surface/70",
                  )}
                >
                  {n || ""}
                </span>
                <span className="block truncate px-1.5 pt-1 text-[12px]">{p.fileName}</span>
                <span className="block truncate px-1.5 pb-1.5 text-[11px] text-fg-2">
                  {p.addedBy}, {p.added}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {ticked.length > 0 && (
        <div
          role="region"
          aria-label="Ticked photos"
          className="fixed inset-x-0 bottom-16 z-20 border-t border-line bg-surface-2 px-4 py-3 lg:bottom-0 lg:left-60 lg:px-8 print:hidden"
        >
          <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-2">
            <p className="mr-auto font-semibold">
              {plural(ticked.length, "photo")} ticked
              {tooMany && <span className="block text-[13px] font-normal text-attention">Up to {PHOTOS_PER_ITEM} photos per item.</span>}
              {ticked.length > MAX_DELETE && <span className="block text-[13px] font-normal text-attention">Delete up to {MAX_DELETE} photos at a time.</span>}
            </p>
            {tooMany ? (
              <>
                <Button disabled>New coral or unique piece</Button>
                <Button variant="outline" disabled>
                  New product
                </Button>
              </>
            ) : (
              <>
                <Button asChild>
                  <Link href={`/admin/livestock/new?inbox=${ids}`}>New coral or unique piece</Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href={`/admin/products/new?inbox=${ids}`}>New product</Link>
                </Button>
              </>
            )}
            <Button variant="danger" disabled={ticked.length > MAX_DELETE} onClick={() => (setError(undefined), setConfirm(true))}>
              Delete
            </Button>
            <Button variant="ghost" onClick={() => setTicked([])}>
              Clear
            </Button>
          </div>
        </div>
      )}

      <Dialog open={confirm} onOpenChange={(o) => !pending && setConfirm(o)}>
        <DialogContent
          title={`Delete ${plural(ticked.length, "photo")}?`}
          description="They are removed from the inbox for everyone and can't be brought back."
        >
          {error && <Alert className="mb-3">{error}</Alert>}
          <div className="flex flex-wrap gap-3">
            <Button variant="destructive" className="h-11" disabled={pending} onClick={remove}>
              {pending ? "Deleting…" : "Delete photos"}
            </Button>
            <Button variant="outline" className="h-11" disabled={pending} onClick={() => setConfirm(false)}>
              Keep them
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
