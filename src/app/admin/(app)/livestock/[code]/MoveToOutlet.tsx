"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { ACTION_FAILED } from "@/lib/action-failed";
import { moveCoralAction } from "@/modules/livestock/actions";

/** Where the piece is, and "Move to outlet" for staff who handle livestock (outlets design, decision 2). */
export function MoveToOutlet({
  code,
  outlet,
  outlets,
  canMove,
}: {
  code: string;
  outlet: { id: string; name: string };
  outlets: { id: string; name: string }[];
  canMove: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string }>();
  const others = outlets.filter((o) => o.id !== outlet.id);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Outlet</CardTitle>
      </CardHeader>
      <div className="space-y-3 p-4">
        <p data-coral-outlet={outlet.id}>
          At <span className="font-semibold">{outlet.name}</span>
        </p>
        {canMove && others.length > 0 && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const to = String(new FormData(e.currentTarget).get("outletId") ?? "");
              setMessage(undefined);
              start(async () => {
                try {
                  const r = await moveCoralAction({ code, outletId: to });
                  if (!r.ok) return setMessage({ tone: "error", text: r.error });
                  setMessage({ tone: "success", text: `${code} is now at ${r.outlet}.` });
                  router.refresh();
                } catch {
                  setMessage({ tone: "error", text: ACTION_FAILED });
                }
              });
            }}
          >
            <div className="min-w-0 flex-1 basis-40">
              <label htmlFor="move-outlet" className="mb-1.5 block text-[14px] font-medium">
                Move to outlet
              </label>
              <select
                id="move-outlet"
                name="outletId"
                className="h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-[15px] text-fg focus:border-focus focus:outline-none"
              >
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
            <Button type="submit" variant="outline" className="h-11" disabled={pending}>
              Move
            </Button>
          </form>
        )}
        <div aria-live="polite">{message && <Alert tone={message.tone}>{message.text}</Alert>}</div>
      </div>
    </Card>
  );
}
