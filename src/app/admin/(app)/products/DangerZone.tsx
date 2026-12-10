"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ACTION_FAILED } from "@/lib/action-failed";
import { deleteProductAction } from "@/modules/catalog/actions";
import type { EditorProduct } from "./types";

/**
 * Deleting a product for good (Owner and Developer). Shown only with catalog.delete; the service checks again. A product
 * that was ordered or is held shows why it stays instead of the button.
 */
export function DangerZone({ product, dirty }: { product: Pick<EditorProduct, "id" | "name" | "deleteBlock">; dirty: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function remove() {
    setBusy(true);
    setError(undefined);
    try {
      const r = await deleteProductAction({ id: product.id });
      if (!r.ok) return setError(r.error);
      router.push("/admin/products");
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Danger</CardTitle>
      </CardHeader>
      <div className="space-y-3 p-4 sm:p-5">
        {product.deleteBlock ? (
          <p className="text-fg-2">{product.deleteBlock}</p>
        ) : (
          <>
            {dirty && <p className="text-[13px] text-fg-2">Save your changes before deleting.</p>}
            <Button type="button" variant="danger" size="lg" disabled={busy || dirty} onClick={() => (setError(undefined), setOpen(true))}>
              Delete product
            </Button>
          </>
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={`Delete ${product.name}?`}
          description="Its sizes, stock at every outlet, stock history and photos go for good. This can't be undone."
        >
          {error && <Alert className="mb-3">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" className="h-11" disabled={busy} onClick={remove}>
              {busy ? "Deleting…" : "Delete product"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
