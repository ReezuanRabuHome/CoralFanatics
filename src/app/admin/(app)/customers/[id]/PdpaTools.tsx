"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Download } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { useHydrated } from "@/lib/use-hydrated";
import { anonymiseCustomerAction } from "@/modules/customers/actions";

/**
 * The Owner's PDPA tools on a customer's page: Export data (a JSON download of everything held about them) and
 * Anonymise (after typing their email). The server re-checks the permission, the email and the open orders.
 */
export function PdpaTools({ customer: c }: { customer: { id: string; name: string; email: string; openOrders: number; anonymised: boolean } }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);

  function close() {
    setOpen(false);
    setError(undefined);
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "");
    setError(undefined);
    start(async () => {
      try {
        const r = await anonymiseCustomerAction({ id: c.id, email });
        if (!r.ok) return setError(r.error);
        setOpen(false);
        setDone(true);
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  return (
    <div data-hydrates="" data-ready={ready ? "true" : undefined} className="mt-3 space-y-3">
      <div aria-live="polite">{done && <Alert tone="success">Customer anonymised. Their orders and payments are kept.</Alert>}</div>
      <p className="text-fg-2">Export everything held about this customer, or remove their personal data for good.</p>
      <div className="flex flex-wrap gap-2">
        <a
          href={`/api/customers/${c.id}/export`}
          download
          className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          <Download className="size-4" aria-hidden />
          Export data
        </a>
        {!c.anonymised && (
          <Button variant="danger" className="h-11" disabled={pending} onClick={() => setOpen(true)}>
            Anonymise
          </Button>
        )}
      </div>
      {!c.anonymised && c.openOrders > 0 && (
        <p className="text-[13px] text-fg-2">
          {c.openOrders === 1 ? "One order is" : `${c.openOrders} orders are`} still open. Anonymise works once they are finished or cancelled.
        </p>
      )}

      <Dialog open={open} onOpenChange={(v) => !v && close()}>
        {open && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            title={`Anonymise ${c.name}?`}
            description="This can't be undone. Export their data first if you need a copy."
          >
            <form onSubmit={submit} noValidate className="space-y-4">
              {error && <Alert>{error}</Alert>}
              <div>
                <p className="font-semibold">Removed</p>
                <p className="mt-1 text-fg-2">
                  Their name, email, phone, saved addresses, notes and marketing consent. On each of their orders: the contact and delivery details and their
                  note. Their details in sent emails and in HitPay&apos;s payment records. Links to their orders stop working.
                </p>
              </div>
              <div>
                <p className="font-semibold">Kept</p>
                <p className="mt-1 text-fg-2">
                  Their orders, with the items, amounts, payments, refunds, history and staff notes. They stay in the customer list as &ldquo;Anonymised
                  customer&rdquo;.
                </p>
              </div>
              <div>
                <Label htmlFor="anonymise-email">Type their email to confirm</Label>
                <p id="anonymise-email-hint" className="mb-1.5 text-[13px] break-all text-fg-2">
                  {c.email}
                </p>
                <Input id="anonymise-email" name="email" type="email" autoComplete="off" spellCheck={false} aria-describedby="anonymise-email-hint" required />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={close}>
                  Keep customer
                </Button>
                <Button type="submit" variant="destructive" className="h-11" disabled={pending}>
                  Anonymise customer
                </Button>
              </div>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
