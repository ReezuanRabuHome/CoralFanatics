"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ACTION_FAILED } from "@/lib/action-failed";
import { deleteCoralAction } from "@/modules/livestock/actions";

/** Deleting a coral for good (Owner and Developer). Shown only with catalog.delete; the service checks again. */
export function CoralDangerZone({ code, deleteBlock }: { code: string; deleteBlock: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function remove() {
    setBusy(true);
    setError(undefined);
    try {
      const r = await deleteCoralAction({ code });
      if (!r.ok) return setError(r.error);
      router.push("/admin/livestock");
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
      <div className="p-4">
        {deleteBlock ? (
          <p className="text-fg-2">{deleteBlock}</p>
        ) : (
          <Button type="button" variant="danger" size="lg" onClick={() => (setError(undefined), setOpen(true))}>
            Delete coral
          </Button>
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={`Delete ${code}?`} description="The coral, its photos and its history go for good. Its ID is never used again.">
          {error && <Alert className="mb-3">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" className="h-11" disabled={busy} onClick={remove}>
              {busy ? "Deleting…" : "Delete coral"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
