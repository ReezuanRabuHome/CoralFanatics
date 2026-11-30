"use client";

import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createBrandAction } from "@/modules/catalog/actions";
import { ACTION_FAILED } from "@/lib/action-failed";

/** Adds a brand without leaving the product. It sits inside the product's form, so its submit must not reach it. */
export function NewBrandDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (b: { id: string; name: string }) => void;
}) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    // React events cross the dialog's portal, so stop the product form from also seeing this submit.
    e.preventDefault();
    e.stopPropagation();
    const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
    setBusy(true);
    setError(undefined);
    try {
      const r = await createBrandAction({ name });
      if (!r.ok) return setError(r.error);
      onCreated({ id: (r as unknown as { id: string }).id, name });
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (setError(undefined), onOpenChange(o))}>
      <DialogContent title="New brand" description="Brands are shared by every product.">
        <form onSubmit={submit} className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <div>
            <Label htmlFor="new-brand-name">Brand name</Label>
            <Input id="new-brand-name" name="name" required maxLength={60} autoComplete="off" />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="h-11" disabled={busy}>
              Add brand
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
