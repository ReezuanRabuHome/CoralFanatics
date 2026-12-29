"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { markPreOrderArrivedAction, setOrderDayAction } from "@/modules/orders/actions";
import { placedAt } from "../format";

/**
 * An order with a pre-order item (pre-order design): while it waits, Mark arrived (which emails the customer to arrange
 * the day); once arrived, Set the day so the order shows in the Today tabs and on the packing slip.
 */
export function PreOrderPanel({
  number,
  method,
  arrivedAt,
  scheduledDate,
  scheduledWindow,
  can,
}: {
  number: string;
  method: "COLLECTION" | "DELIVERY";
  arrivedAt: Date | null;
  scheduledDate: string | null;
  scheduledWindow: string | null;
  can: { markArrived: boolean; setDay: boolean };
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [email, setEmail] = useState(true);
  const how = method === "COLLECTION" ? "collection" : "delivery";

  async function call(fn: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      setDone(success);
      router.refresh();
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-6 p-5" data-testid="pre-order-panel">
      <h2 className="text-[16px] font-semibold">Pre-order</h2>
      {error && <Alert className="mt-3">{error}</Alert>}
      {done && (
        <Alert className="mt-3" tone="success">
          {done}
        </Alert>
      )}
      {!arrivedAt ? (
        <>
          <p className="mt-2 text-fg-2">
            Waiting for the pre-order item. The whole order goes out together, so nothing is prepared until it arrives. When it comes in, press Mark arrived.
          </p>
          {can.markArrived && (
            <div className="mt-4 flex flex-wrap items-center gap-4">
              <Button
                type="button"
                disabled={busy}
                onClick={() =>
                  call(
                    () => markPreOrderArrivedAction({ number, emailCustomer: email }),
                    email ? `Marked arrived. The customer is emailed to arrange ${how}.` : "Marked arrived.",
                  )
                }
              >
                Mark arrived
              </Button>
              <label className="flex min-h-11 items-center gap-2 text-[15px]">
                <input type="checkbox" checked={!email} onChange={(e) => setEmail(!e.target.checked)} className="size-5 accent-[var(--color-accent)]" />
                Don&apos;t email the customer
              </label>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="mt-2 text-fg-2">
            Arrived {placedAt(arrivedAt)}. Agree a day for {how} with the customer, then set it here: the order then shows in Today&apos;s{" "}
            {method === "COLLECTION" ? "collections" : "deliveries"} and on the packing slip.
          </p>
          {can.setDay && (
            <form
              className="mt-4 flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const date = String(f.get("date") ?? "");
                const window = String(f.get("window") ?? "");
                void call(() => setOrderDayAction({ number, date, window }), "Day saved.");
              }}
            >
              <div>
                <Label htmlFor="pre-order-date">Day</Label>
                <Input id="pre-order-date" name="date" type="date" required defaultValue={scheduledDate ?? ""} className="w-auto" />
              </div>
              <div>
                <Label htmlFor="pre-order-window">Time (optional)</Label>
                <Input id="pre-order-window" name="window" maxLength={40} placeholder="e.g. 2pm to 4pm" defaultValue={scheduledWindow ?? ""} />
              </div>
              <Button type="submit" variant="outline" disabled={busy}>
                Set the day
              </Button>
            </form>
          )}
        </>
      )}
    </Card>
  );
}
