"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createBrandAction, deleteBrandAction, renameBrandAction } from "@/modules/catalog/actions";
import { brandDeleteBlock } from "@/modules/catalog/delete-rules";
import { ACTION_FAILED } from "@/lib/action-failed";

type Brand = { id: string; name: string; productCount: number };

export function BrandList({ brands, canDelete = false }: { brands: Brand[]; canDelete?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [rename, setRename] = useState<Brand>();
  const [remove, setRemove] = useState<Brand>();

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(undefined);
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) return setError(r.error);
        after?.();
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  return (
    <div className="mt-6">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const name = String(new FormData(form).get("name") ?? "");
          run(
            () => createBrandAction({ name }),
            () => form.reset(),
          );
        }}
      >
        <div className="min-w-0 flex-1 basis-56">
          <Label htmlFor="brand-new">Brand name</Label>
          <Input id="brand-new" name="name" required maxLength={60} autoComplete="off" />
        </div>
        <Button type="submit" size="lg" disabled={pending}>
          Add brand
        </Button>
      </form>
      <div aria-live="polite" className="mt-4">
        {error && !rename && !remove && <Alert>{error}</Alert>}
      </div>

      {brands.length === 0 ? (
        <p className="mt-6 text-fg-2">No brands yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-line rounded-[10px] border border-line bg-surface-2">
          {brands.map((b) => {
            const block = canDelete ? brandDeleteBlock(b) : null;
            return (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{b.name}</p>
                  <p className="text-[13px] text-fg-2">
                    {b.productCount} product{b.productCount === 1 ? "" : "s"}
                  </p>
                </div>
                <div className="flex flex-col items-end">
                  <div className="flex gap-1">
                    <Button type="button" variant="ghost" className="h-11" aria-label={`Rename ${b.name}`} onClick={() => (setError(undefined), setRename(b))}>
                      <Pencil aria-hidden />
                      Rename
                    </Button>
                    {canDelete && (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-11"
                        aria-label={`Delete ${b.name}`}
                        aria-describedby={block ? `brand-${b.id}-why` : undefined}
                        disabled={!!block}
                        title={block ?? undefined}
                        onClick={() => (setError(undefined), setRemove(b))}
                      >
                        <Trash2 aria-hidden />
                        Delete
                      </Button>
                    )}
                  </div>
                  {/* Visible, not only the tooltip: a phone or iPad never shows a title. */}
                  {block && (
                    <p id={`brand-${b.id}-why`} className="text-[13px] text-fg-2">
                      {block}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={!!rename} onOpenChange={(o) => !o && (setRename(undefined), setError(undefined))}>
        {rename && (
          <DialogContent title={`Rename ${rename.name}`}>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                const name = String(new FormData(e.currentTarget).get("name") ?? "");
                run(
                  () => renameBrandAction({ id: rename.id, name }),
                  () => setRename(undefined),
                );
              }}
            >
              {error && <Alert>{error}</Alert>}
              <div>
                <Label htmlFor="brand-rename">Brand name</Label>
                <Input id="brand-rename" name="name" required maxLength={60} defaultValue={rename.name} autoComplete="off" />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={() => setRename(undefined)}>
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

      <Dialog open={!!remove} onOpenChange={(o) => !o && (setRemove(undefined), setError(undefined))}>
        {remove && (
          <DialogContent title={`Delete ${remove.name}?`} description="Only brands no product uses can be deleted.">
            {error && <Alert className="mb-3">{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="h-11" onClick={() => setRemove(undefined)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                className="h-11"
                disabled={pending}
                onClick={() =>
                  run(
                    () => deleteBrandAction({ id: remove.id }),
                    () => setRemove(undefined),
                  )
                }
              >
                Delete brand
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
