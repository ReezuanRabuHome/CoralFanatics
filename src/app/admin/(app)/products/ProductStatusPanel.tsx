"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { archiveProductAction, publishProductAction, restoreProductAction, unpublishProductAction } from "@/modules/catalog/actions";
import { formatPrice } from "@/lib/money";
import type { SizeChange } from "@/modules/catalog/products";
import type { EditorCan, EditorHistory, EditorProduct } from "./types";
import { ACTION_FAILED } from "@/lib/action-failed";

const STATUS = { DRAFT: "Draft", PUBLISHED: "Published", ARCHIVED: "Archived" } as const;
const when = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(new Date(d));

const FIELD: Record<string, string> = {
  name: "name",
  categoryId: "category",
  brandId: "brand",
  isLivestock: "livestock flag",
  maxPerOrder: "per-order limit",
  collectionOnly: "collection only",
  careProfile: "care",
  descriptionJson: "description",
  highlights: "highlights",
  specs: "specifications",
};

/** One plain-English line for an audit row of this product. */
export function describeChange(h: Pick<EditorHistory, "action" | "after">): string {
  const after = (h.after ?? {}) as Record<string, unknown>;
  switch (h.action) {
    case "product.created": {
      const stock = Number(after.openingStock ?? 0);
      return `Created with ${after.sizes ?? 0} size${after.sizes === 1 ? "" : "s"}${stock ? ` and ${stock} in opening stock` : ""}`;
    }
    case "product.updated": {
      const parts = Object.keys(after)
        .filter((k) => FIELD[k])
        .map((k) => FIELD[k]!);
      const sizes = (after.sizes ?? {}) as Record<string, string[]>;
      for (const [k, label] of [
        ["added", "added"],
        ["changed", "changed"],
        ["archived", "archived"],
        ["deleted", "removed"],
      ] as const)
        if (sizes[k]?.length) parts.push(`${label} size${sizes[k]!.length === 1 ? "" : "s"} ${sizes[k]!.join(", ")}`);
      for (const c of (sizes as unknown as { changes?: SizeChange[] }).changes ?? []) {
        if (c.priceCents) parts.push(`${c.size} price ${formatPrice(c.priceCents.from)} to ${formatPrice(c.priceCents.to)}`);
        if (c.sku) parts.push(`${c.size} SKU ${c.sku.from} to ${c.sku.to}`);
      }
      if (after.photosAdded) parts.push(`${after.photosAdded} photo${after.photosAdded === 1 ? "" : "s"} added`);
      return parts.length ? `Changed: ${parts.join("; ")}` : "Saved";
    }
    case "product.published":
      return "Published";
    case "product.unpublished":
      return "Unpublished";
    case "product.archived":
      return "Archived";
    case "product.restored":
      return "Restored to draft";
    case "product.type_changed":
      return "Type changed";
    case "product.photos_added":
      return "Photos added";
    case "product.photos_reordered":
      return "Photos reordered";
    case "product.photo_described":
      return "Photo described";
    case "product.photo_representative":
      return "Representative photo changed";
    case "product.photo_deleted":
      return "Photo deleted";
    default:
      return h.action.replace(/^product\./, "").replace(/_/g, " ");
  }
}

/** Status and the buttons that change it. Each button is offered only if the person may do it (the server checks too). */
export function VisibilityPanel({ product, can, dirty }: { product: EditorProduct; can: EditorCan; dirty: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [confirmArchive, setConfirmArchive] = useState(false);

  function run(fn: (i: { id: string }) => Promise<{ ok: boolean; error?: string }>, message: string) {
    setError(undefined);
    setDone(undefined);
    start(async () => {
      try {
        const r = await fn({ id: product.id });
        if (!r.ok) return setError(r.error);
        setConfirmArchive(false);
        setDone(message);
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }
  const s = product.status;
  // A first publish puts the prices on the shop: only for someone who can change prices (the server checks too).
  const firstPublishBlocked = !product.firstPublishedAt && product.inventoryModel === "QUANTITY" && !can.price;
  return (
    <div>
      <p className="flex items-center gap-2">
        <span className="text-fg-2">Status</span>
        <span data-testid="product-status" className="font-semibold">
          {STATUS[s]}
        </span>
      </p>
      <p className="mt-1 text-[13px] text-fg-2">
        {s === "DRAFT" &&
          (firstPublishBlocked
            ? "Only staff can see a draft. The Owner publishes it the first time, as that puts its prices on the shop."
            : "Only staff can see a draft. Publishing needs at least one photo and one active size.")}
        {s === "PUBLISHED" && "On sale. Unpublish to take it off the shop without archiving it."}
        {s === "ARCHIVED" && "Hidden from the shop and the lists. Restore it to work on it again."}
      </p>
      <div className="mt-3 space-y-3" aria-live="polite">
        {error && <Alert>{error}</Alert>}
        {done && <Alert tone="success">{done}</Alert>}
        {dirty && <p className="text-[13px] text-fg-2">Save your changes before changing the status.</p>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {s === "DRAFT" && can.publish && !firstPublishBlocked && (
          <Button type="button" className="h-11" disabled={pending || dirty} onClick={() => run((i) => publishProductAction(i), "Published.")}>
            Publish
          </Button>
        )}
        {s === "PUBLISHED" && can.publish && (
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={pending || dirty}
            onClick={() => run((i) => unpublishProductAction(i), "Unpublished.")}
          >
            Unpublish
          </Button>
        )}
        {s !== "ARCHIVED" && can.archive && (
          <Button type="button" variant="danger" className="h-11" disabled={pending || dirty} onClick={() => setConfirmArchive(true)}>
            Archive
          </Button>
        )}
        {s === "ARCHIVED" && can.archive && (
          <Button type="button" variant="outline" className="h-11" disabled={pending} onClick={() => run((i) => restoreProductAction(i), "Restored to draft.")}>
            Restore
          </Button>
        )}
      </div>
      <Dialog open={confirmArchive} onOpenChange={setConfirmArchive}>
        <DialogContent
          title={`Archive ${product.name}?`}
          description="It comes off the shop and out of the lists. Its sizes, stock and history are kept, and you can restore it later."
        >
          {error && <Alert className="mb-3">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={() => setConfirmArchive(false)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" className="h-11" disabled={pending} onClick={() => run((i) => archiveProductAction(i), "Archived.")}>
              Archive product
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function HistoryList({ history }: { history: EditorHistory[] }) {
  if (history.length === 0) return <p className="text-fg-2">No changes recorded yet.</p>;
  return (
    <ol className="divide-y divide-line">
      {history.map((h) => (
        <li key={h.id} className="py-2.5">
          <p>{describeChange(h)}</p>
          <p className="text-[12px] text-fg-2">
            {when(h.at)} · {h.actorName ?? "System"}
          </p>
        </li>
      ))}
    </ol>
  );
}
