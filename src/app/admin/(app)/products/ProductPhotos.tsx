"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { ArrowLeft, ArrowRight, Trash2 } from "lucide-react";
import { mediaUrl } from "@/components/admin/CoralCard";
import { PhotoPicker } from "@/components/admin/PhotoPicker";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  addProductPhotosAction,
  deleteProductPhotoAction,
  reorderProductPhotosAction,
  setProductPhotoAltTextAction,
  setRepresentativeAction,
} from "@/modules/catalog/actions";
import type { EditorPhoto } from "./types";
import { ACTION_FAILED } from "@/lib/action-failed";

const MAX = 8;

/**
 * Photos of a saved product. Each change is saved straight away (reorder, describe, representative, delete,
 * add), so nothing here waits for the main Save button.
 */
export function ProductPhotos({ productId, photos, livestock, editable }: { productId: string; photos: EditorPhoto[]; livestock: boolean; editable: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [uploads, setUploads] = useState<{ ids: string[]; busy: boolean }>({ ids: [], busy: false });
  const [pickerKey, setPickerKey] = useState(0);
  const [alt, setAlt] = useState<{ id: string; text: string }>();
  const onPhotos = useCallback((ids: string[], busy: boolean) => setUploads({ ids, busy }), []);

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(undefined);
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) return setError(r.error);
        setAlt(undefined);
        after?.();
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }
  const move = (i: number, d: -1 | 1) => {
    const order = photos.map((p) => p.id);
    [order[i], order[i + d]] = [order[i + d]!, order[i]!];
    run(() => reorderProductPhotosAction({ id: productId, imageIds: order }));
  };

  return (
    <div>
      {error && !alt && <Alert className="mb-3">{error}</Alert>}
      {photos.length === 0 && <p className="mb-3 text-fg-2">No photos yet. Publishing needs at least one.</p>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {photos.map((p, i) => (
          <li key={p.id} className="overflow-hidden rounded-[10px] border border-line bg-surface">
            <div className="relative aspect-square bg-[#06090b]">
              {/* eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route */}
              <img src={mediaUrl(p.r2KeyBase, 600)} alt={p.altText} className="size-full object-cover" />
              {p.isPrimary && <span className="absolute top-2 left-2 rounded-[6px] bg-surface/90 px-2 py-0.5 text-[12px]">Main photo</span>}
            </div>
            {editable && (
              <div className="space-y-1 p-2">
                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    className="size-11 px-0"
                    aria-label={`Move photo ${i + 1} left`}
                    disabled={pending || i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowLeft aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="size-11 px-0"
                    aria-label={`Move photo ${i + 1} right`}
                    disabled={pending || i === photos.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowRight aria-hidden />
                  </Button>
                  <Button type="button" variant="ghost" className="h-11" disabled={pending} onClick={() => setAlt({ id: p.id, text: p.altText })}>
                    Describe
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="size-11 px-0"
                    aria-label={`Delete photo ${i + 1}`}
                    disabled={pending}
                    onClick={() => run(() => deleteProductPhotoAction({ imageId: p.id }))}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
                {livestock && (
                  <label className="flex min-h-11 items-center gap-2 px-1 text-[13px]">
                    <input
                      type="checkbox"
                      className="size-5 accent-[var(--color-accent)]"
                      checked={p.isRepresentative}
                      disabled={pending}
                      onChange={(e) => run(() => setRepresentativeAction({ imageId: p.id, on: e.target.checked }))}
                    />
                    Representative photo
                  </label>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {livestock && photos.length > 0 && (
        <p className="mt-2 text-[13px] text-fg-2">A representative photo is marked on the shop as an example of the fish, not the exact one you will get.</p>
      )}
      {editable && photos.length < MAX && (
        <div className="mt-4 space-y-3">
          <PhotoPicker key={pickerKey} max={MAX} existing={photos.length} onChange={onPhotos} />
          {uploads.ids.length > 0 && (
            <Button
              type="button"
              className="h-11"
              disabled={pending || uploads.busy}
              onClick={() =>
                run(
                  () => addProductPhotosAction({ id: productId, uploadIds: uploads.ids }),
                  () => setPickerKey((k) => k + 1),
                )
              }
            >
              Add {uploads.ids.length} photo{uploads.ids.length === 1 ? "" : "s"}
            </Button>
          )}
        </div>
      )}

      <Dialog open={!!alt} onOpenChange={(o) => !o && (setAlt(undefined), setError(undefined))}>
        {alt && (
          <DialogContent title="Describe this photo" description="Shown to people using screen readers, e.g. “Pair of clownfish in an anemone”.">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const altText = String(new FormData(e.currentTarget).get("alt") ?? "");
                run(() => setProductPhotoAltTextAction({ imageId: alt.id, altText }));
              }}
              className="space-y-4"
            >
              {error && <Alert>{error}</Alert>}
              <div>
                <Label htmlFor="photo-alt">Description</Label>
                <Input id="photo-alt" name="alt" required maxLength={200} defaultValue={alt.text} />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={() => setAlt(undefined)}>
                  Cancel
                </Button>
                <Button type="submit" className="h-11" disabled={pending}>
                  Save
                </Button>
              </div>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
